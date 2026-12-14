"""Silero VAD on the chip path of KEHOACH 3.10 and 3.14: import writes the pinned ONNX as a run, model.py and
silero_front held to onnxruntime; ptq quantises under each calibration of rung 2, mixed puts rung 3's int16 and W8A16
on its ops; every row streams val sessions simulated again, state fed back, cut as the board cuts (afe/vad.md 8), held
to float in <run>/int8/<input>/ladder.yaml; confirm holds rows near the gate on more sessions; deploy puts a confirmed
row into firmware/models; timing and same-int8 are the speed loop's hooks.
Run: python -m srpipe.tasks.vad.quant import | ptq | mixed | confirm | deploy | timing | same-int8 <run>"""

from __future__ import annotations

import argparse
import hashlib
import itertools
import shutil
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass, replace
from pathlib import Path

import numpy as np
import torch
import yaml

from srpipe.compress.quant import esp_ppq_patches, export_espdl, mixed_espdl, ptq_espdl
from srpipe.core import run_dir, splits
from srpipe.core.audio_io import to_float
from srpipe.core.config import CONFIGS, ML_ROOT, data_paths, int8_dir, load_yaml
from srpipe.dsp.afe import vad as afe_vad
from srpipe.dsp.spec import silero_front
from srpipe.export import pack_models, update_lock
from srpipe.generated import afe, grid
from srpipe.metrics.vad import with_hangover
from srpipe.scenes import device
from srpipe.tasks.vad import BRANCH, model

CONFIG = CONFIGS / "models" / "vad.yaml"
LADDER = BRANCH
MODEL_FILE = "model.onnx"
INT8_DIR, GRAPH_FILE, LADDER_FILE = int8_dir(), "graph.native", "ladder.yaml"
SESSIONS_DIR, SESSIONS_MANIFEST = "sessions", "manifest.yaml"
CALIB, ROWS, CONFIRM = "calib", "rows", "confirm"
STREAMS = {CALIB: 1, ROWS: 2, CONFIRM: 3}  # rng streams of the drawn sessions, beside the seed
COUNTS = {CALIB: "calib_sessions", ROWS: "rows_sessions", CONFIRM: "confirm_sessions"}
CONFIRM_FILE = "confirm.yaml"
NET = "silero"
DEPLOYED = f"{pack_models.VAD_PREFIX}{NET}"  # lock row, entry and folder (KEHOACH 6.3)
WINDOW_FILE = f"{DEPLOYED}.window.bin"
INPUTS = ("pre_agc", "post_agc")
HOP = grid.HOP_SAMPLES
HOP_S = HOP / grid.SAMPLE_RATE_HZ
HOPS_PER_CHUNK = silero_front.CHUNK_SAMPLES // HOP
HANG_HOPS = afe_vad.hangover_hops(afe.VAD_HANGOVER_MS)
SAMPLE_RATE = np.array(grid.SAMPLE_RATE_HZ, dtype=np.int64)
RANK_BATCHES = 1024
LUT_OPS = ["Sigmoid", "Tanh"]
MIXED_KINDS = ["tops", "int16", "luts", "w8a16"]
_sim: dict = {}


@dataclass(frozen=True)
class Session:
    """A session simulated again: the chain's clean int16 samples, the agc's gain a hop, the talker's own vad a hop,
    each clip's [first, stop) output hops and the pool its noise came from."""

    clean: np.ndarray
    gain_db: np.ndarray
    heard: np.ndarray
    clip_hops: list[tuple[int, int]]
    pool: str


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def source_file(cfg: dict) -> Path:
    import silero_vad

    return Path(silero_vad.__file__).parent / cfg["source"]["file"]


def test_signal(chunks: int) -> np.ndarray:
    """A deterministic stream for the rewrite check: a voiced glide with harmonics in bursts, light noise between."""
    rng = np.random.default_rng(0)
    t = np.arange(chunks * silero_front.CHUNK_SAMPLES) / grid.SAMPLE_RATE_HZ
    phase = 2.0 * np.pi * np.cumsum(140.0 + 60.0 * np.sin(2.0 * np.pi * 0.4 * t)) / grid.SAMPLE_RATE_HZ
    voiced = (np.sin(phase) + 0.5 * np.sin(2 * phase) + 0.25 * np.sin(3 * phase)) * (t % 1.5 < 0.9)
    return (0.1 * voiced + rng.normal(0.0, 0.005, t.size)).astype(np.float32)


def rewrite_gap(onnx_file: Path, chunks: int) -> float:
    """Largest gap of the front end and model.py's network to onnxruntime on Silero's own graph, over the speech
    probability and both states of every chunk of test_signal, the state carried on both sides."""
    import onnxruntime

    sess = onnxruntime.InferenceSession(str(onnx_file), providers=["CPUExecutionProvider"])
    net, front = model.load(onnx_file), silero_front.Front(model.window(onnx_file))
    x = test_signal(chunks)
    state = np.zeros((2, 1, model.HIDDEN), np.float32)
    context = np.zeros((1, silero_front.CONTEXT_SAMPLES), np.float32)
    h, c = (torch.from_numpy(s) for s in model.zero_state())
    gap = 0.0
    with torch.no_grad():
        for k in range(chunks):
            chunk = x[k * silero_front.CHUNK_SAMPLES : (k + 1) * silero_front.CHUNK_SAMPLES]
            heard = np.concatenate([context, chunk[None]], axis=1)
            want, state = sess.run(None, {"input": heard, "state": state, "sr": SAMPLE_RATE})
            context = heard[:, -silero_front.CONTEXT_SAMPLES :]
            p, h, c = net(torch.from_numpy(model.as_input(front.step(chunk))), h, c)
            gaps = [abs(float(p) - float(want.reshape(-1)[0]))]
            gaps += [float(np.abs(h.numpy() - state[0]).max()), float(np.abs(c.numpy() - state[1]).max())]
            gap = max(gap, *gaps)
    return gap


def import_run(cfg: dict) -> Path:
    """artifacts/vad/runs/<run>/ holding silero-vad's 16 kHz ONNX at its pin; refused when the installed file is
    another, or when the front end and rewrite stray from onnxruntime by more than rewrite_rtol."""
    found = source_file(cfg)
    if (digest := sha256(found)) != cfg["source"]["sha256"]:
        raise ValueError(f"{found}: sha256 {digest}, the pin is {cfg['source']['sha256']}")
    run = run_dir.create_run_dir(ML_ROOT / "artifacts", BRANCH, cfg)
    shutil.copyfile(found, run / MODEL_FILE)
    if (gap := rewrite_gap(run / MODEL_FILE, cfg["rewrite_chunks"])) > cfg["rewrite_rtol"]:
        raise ValueError(f"{run}: the rewrite strays {gap:.3g} from onnxruntime, over {cfg['rewrite_rtol']}")
    return run


def _init(built: dict, paths: dict) -> None:
    from srpipe.tasks.command.ctc.tone_flip import simulation

    _sim["sim"] = simulation(built, paths, with_pitch=False)


def _simulate(job: tuple[int, list]) -> tuple[int, dict]:
    k, rows = job
    sim = _sim["sim"]
    captured, spans, draws, heard = device.simulate_session(
        sim.cfg, k, rows, sim.bank, sim.mics, sim.pools, sim.readers, sim.floor, sim.speeds
    )
    clean, figures, _ = device.listen(captured, replace(sim.chain_cfg, agc_start_db=draws.get("agc_start_db")), sim.mel)
    clips = [(a // HOP + device.CHAIN_LAG_HOPS, -(-b // HOP) + device.CHAIN_LAG_HOPS) for a, b in spans]
    pool = (draws.get("noise") or {}).get("pool", "none")
    return k, {"clean": clean, "gain_db": figures[:, 2].copy(), "heard": heard, "clips": np.array(clips), "pool": pool}


def drawn_sessions(cfg: dict, run: Path, paths: dict, kind: str, workers: int) -> list[Session]:
    """quant.calib_sessions train, quant.rows_sessions or quant.confirm_sessions val sessions of the command build,
    drawn with the seed and simulated again on the chain SRPIPE_NS names, kept under <run>/sessions/<kind>/ and read
    back while its manifest still holds."""
    q = cfg["quant"]
    folder = paths["processed"] / "command" / q["build"]
    files = sorted(p.name for p in folder.glob("train*") if p.is_dir()) if kind == CALIB else ["val"]
    count = q[COUNTS[kind]]
    keep = run / SESSIONS_DIR / kind
    want = {"build": q["build"], "files": files, "seed": q["seed"], "count": count} | device.heard_ns()
    if (keep / SESSIONS_MANIFEST).is_file() and yaml.safe_load((keep / SESSIONS_MANIFEST).read_text()) == want:
        return [_read_session(p) for p in sorted(keep.glob("s*.npz"))]
    built_of, all_sessions = {}, []
    for name in files:
        built_of[name] = yaml.safe_load((folder / name / "manifest.yaml").read_text(encoding="utf-8"))
        rows = splits.read_split(paths["splits"] / "command" / q["build"] / f"{name}.txt") * built_of[name]["repeats"]
        per = built_of[name]["config"]["session"]["items"]
        all_sessions += [(name, k, rows[i : i + per]) for k, i in enumerate(range(0, len(rows), per))]
    rng = np.random.default_rng([q["seed"], STREAMS[kind]])
    picked = [all_sessions[j] for j in sorted(rng.choice(len(all_sessions), count, replace=False))]
    shutil.rmtree(keep, ignore_errors=True)
    keep.mkdir(parents=True)
    for name in files:
        jobs = [(k, rows) for n, k, rows in picked if n == name]
        if not jobs:
            continue
        with ProcessPoolExecutor(workers, initializer=_init, initargs=(built_of[name], paths)) as pool:
            for k, d in pool.map(_simulate, jobs):
                np.savez(keep / f"s_{name}_{k:05d}.npz", **d)
    (keep / SESSIONS_MANIFEST).write_text(yaml.safe_dump(want, sort_keys=False), encoding="utf-8")
    return [_read_session(p) for p in sorted(keep.glob("s*.npz"))]


def _read_session(path: Path) -> Session:
    d = np.load(path)
    clips = [(int(a), int(b)) for a, b in d["clips"]]
    return Session(d["clean"], d["gain_db"], d["heard"].astype(bool), clips, str(d["pool"]))


def heard_samples(session: Session, kind: str) -> np.ndarray:
    """What the network reads of a session: its clean samples as floats, with the agc's gain of each hop taken back
    out for pre_agc."""
    x = to_float(session.clean)
    if kind == "post_agc":
        return x
    gain = np.repeat(np.float32(10.0) ** (session.gain_db.astype(np.float32) / np.float32(20.0)), HOP)
    n = min(len(x), len(gain))
    return (x[:n] / gain[:n]).astype(np.float32)


def per_hop(chunk_values: np.ndarray, hops: int) -> np.ndarray:
    """Each hop's value as nhan_task has it: a chunk's from its last hop on, so a chunk's first hop still carries the
    chunk before (KEHOACH 3.10); zero ahead of the first chunk and past the last whole one."""
    v = np.repeat(np.asarray(chunk_values, dtype=np.float32), HOPS_PER_CHUNK)
    v = np.concatenate([np.zeros(HOPS_PER_CHUNK - 1, np.float32), v])
    return np.pad(v, (0, max(0, hops - len(v))))[:hops]


def calibration(net: model.SileroBody, mags: list[np.ndarray], every: int) -> list[tuple[torch.Tensor, ...]]:
    """Every every-th chunk of each session as (magnitudes, h, c), the float state carried through every chunk."""
    calib = []
    with torch.no_grad():
        for session in mags:
            h, c = (torch.from_numpy(s) for s in model.zero_state())
            for k, m in enumerate(session):
                x = torch.from_numpy(model.as_input(m))
                if k % every == 0:
                    calib.append((x, h, c))
                _, h, c = net(x, h, c)
    return calib


def tie_states(graph) -> None:
    """Each state input read on the grid its output comes back on, whatever calibration gave it: the board copies a
    state's int8 from the output into the input unchanged."""
    for into, back in zip(model.INPUTS[1:], model.OUTPUTS[1:], strict=True):
        out_var = graph.outputs[back]
        producer = out_var.source_op
        master = producer.output_quant_config[producer.outputs.index(out_var)]
        var = graph.inputs[into]
        for reader in var.dest_ops:
            config = reader.input_quant_config[reader.inputs.index(var)]
            if config is not master:
                config.dominated_by = master


def fuse_luts(graph, lut_step: int) -> None:
    """Every int16 activation of LUT_OPS as the stepped table esp-dl runs it in, so the simulation is the chip's:
    computed outright, an int16 sigmoid or tanh lands steps away from the board (measurements/afe/vad.md section 9)."""
    from esp_ppq.quantization.optim import EspdlLUTFusionPass

    EspdlLUTFusionPass(target_ops=LUT_OPS, lut_step=lut_step).optimize(graph)


def quantise(
    net: model.SileroBody, calib: list[tuple[torch.Tensor, ...]], work: Path, rungs: dict, patches: list, lut_step: int
):
    """The step graph quantised under rungs, its int16 activations as tables, each state input tied to its output's
    grid; refused when one still goes in at another exponent than it comes out at."""
    with esp_ppq_patches.applied(patches):
        graph = ptq_espdl.quantize_named(net, calib, work, rungs, model.INPUTS, model.OUTPUTS)
    fuse_luts(graph, lut_step)
    tie_states(graph)
    ins, outs = ptq_espdl.ports_of(graph)
    if [p.name for p in ins] != model.INPUTS or [p.name for p in outs] != model.OUTPUTS:
        raise ValueError(f"ESP-PPQ kept ports {ins} and {outs}")
    for into, out in zip(ins[1:], outs[1:], strict=True):
        if into.exponent != out.exponent:
            raise ValueError(f"{into.name} goes in at 2^{into.exponent} and out at 2^{out.exponent}")
    return graph


def simulated(sim: ptq_espdl.Simulator, mags: np.ndarray) -> np.ndarray:
    """The quantised speech probability of each chunk, the quantised state fed back from zero."""
    h, c = model.zero_state()
    out = np.empty(len(mags), dtype=np.float32)
    for k, m in enumerate(mags):
        p, h, c = sim.run(model.as_input(m), h, c)
        out[k] = float(p.reshape(-1)[0])
    return out


def window_figures(sessions: list[Session], decisions: list[np.ndarray], q: dict) -> dict:
    """The board's windows cut on each session's decisions, against the talker's own vad (afe/vad.md section 8):
    shares of clips no utterance reaches, of windows losing over quant.late_hops of speech at their end, of clips lost
    to a window of several, windows over quant.long_s, windows with listen's whole lead, and clips alone and whole."""
    clips = missed = windows = late = merged = long = lead = whole = 0
    for s, vad in zip(sessions, decisions, strict=True):
        found, lost = device.listen_windows(s.clip_hops, vad)
        clips += len(s.clip_hops)
        missed += len(lost)
        for w in found:
            windows += 1
            merged += len(w.clips) - 1
            long += (w.end + 1 - w.start) * HOP_S > q["long_s"]
            lead += w.first_vad - w.start >= device.UTTERANCE_LEAD_HOPS
            first = min(s.clip_hops[k][0] for k in w.clips)
            stop = min(max(s.clip_hops[k][1] for k in w.clips), len(s.heard))
            after = int(s.heard[w.end + 1 : stop].sum()) if w.end + 1 < stop else 0
            before = int(s.heard[first : w.start].sum()) if first < w.start else 0
            late += after > q["late_hops"]
            whole += len(w.clips) == 1 and after <= q["late_hops"] and before == 0
    w = max(windows, 1)
    return {
        "clips": clips,
        "missed": missed / clips,
        "late": late / w,
        "merged": merged / clips,
        "long": long,
        "lead": lead / w,
        "whole": whole / clips,
    }


def decided(sessions: list[Session], probs: list[np.ndarray], threshold: float) -> list[np.ndarray]:
    return [
        with_hangover(per_hop(p, len(s.heard)) >= threshold, HANG_HOPS) for s, p in zip(sessions, probs, strict=True)
    ]


def gap_figures(want: list[np.ndarray], got: list[np.ndarray], threshold: float) -> dict:
    a, b = np.concatenate(want), np.concatenate(got)
    d = np.abs(a - b)
    return {
        "gap_mean": float(d.mean()),
        "gap_p95": float(np.percentile(d, 95)),
        "flips": float(np.mean((a >= threshold) != (b >= threshold))),
    }


def passes(float_figures: dict, row_figures: dict, q: dict) -> bool:
    whole = 100.0 * (float_figures["whole"] - row_figures["whole"])
    missed = 100.0 * (row_figures["missed"] - float_figures["missed"])
    return whole <= q["gate_whole_points"] and missed <= q["gate_missed_points"]


class Ladder:
    """The rows of one input: the network, its float figures and the val sessions every row streams, under
    <run>/int8/<input>/."""

    def __init__(self, cfg: dict, run: Path, paths: dict, kind: str, workers: int) -> None:
        if kind not in INPUTS:
            raise ValueError(f"input {kind}, the branch reads one of {INPUTS}")
        self.cfg, self.q, self.kind = cfg, cfg["quant"], kind
        self.threshold = float(self.q["threshold"][kind])
        self.net = model.load(run / MODEL_FILE)
        window = model.window(run / MODEL_FILE)
        self.calib_mags = [
            silero_front.stream(heard_samples(s, kind), window) for s in drawn_sessions(cfg, run, paths, CALIB, workers)
        ]
        self.sessions = drawn_sessions(cfg, run, paths, ROWS, workers)
        self.row_mags = [silero_front.stream(heard_samples(s, kind), window) for s in self.sessions]
        self.want = [model.stream(self.net, m) for m in self.row_mags]
        self.float_figures = window_figures(self.sessions, decided(self.sessions, self.want, self.threshold), self.q)
        self.folder = run / INT8_DIR / kind
        self.path = self.folder / LADDER_FILE

    def calib(self) -> list[tuple[torch.Tensor, ...]]:
        return calibration(self.net, self.calib_mags, self.q["calib_every"])

    def row(self, name: str, rungs: dict, calib: list[tuple[torch.Tensor, ...]], lut_step: int | None = None) -> dict:
        """One row quantised, its int16 tables at lut_step or quant.lut_step, kept at <input>/<name>/graph.native,
        streamed over the val sessions and written."""
        work, step = self.folder / name, lut_step or self.q["lut_step"]
        graph = quantise(self.net, calib, work, rungs, self.cfg["esp_ppq_patches"], step)
        export_espdl.save_native(graph, work / GRAPH_FILE)
        sim = ptq_espdl.Simulator(graph, self.cfg["esp_ppq_patches"])
        got = [simulated(sim, m) for m in self.row_mags]
        figures = window_figures(self.sessions, decided(self.sessions, got, self.threshold), self.q)
        kept = {k: rungs[k] for k in ("calibration", "int16_ops", "w8a16_ops")}
        row = {"rungs": kept | {"lut_step": step}, **figures}
        row |= gap_figures(self.want, got, self.threshold) | {"passes": passes(self.float_figures, figures, self.q)}
        ladder = yaml.safe_load(self.path.read_text(encoding="utf-8")) if self.path.is_file() else {}
        ladder |= {
            "input": self.kind,
            "threshold": self.threshold,
            "sessions": len(self.sessions),
            "calib_chunks": len(calib),
            "float": self.float_figures,
            "rows": ladder.get("rows", {}) | {name: row},
        } | device.heard_ns()
        self.folder.mkdir(parents=True, exist_ok=True)
        self.path.write_text(yaml.safe_dump(ladder, sort_keys=False), encoding="utf-8")
        print(name, row, flush=True)
        return row


def ptq(cfg: dict, run: Path, paths: dict, kind: str, calibrations: list[str] | None, workers: int) -> Path:
    """Rung 2: each of calibrations, by default all of quant.calibrations, a row of <run>/int8/<input>/ladder.yaml."""
    unknown = sorted(set(calibrations or []) - set(cfg["quant"]["calibrations"]))
    if unknown:
        raise ValueError(f"{unknown} are not among quant.calibrations {cfg['quant']['calibrations']}")
    ladder = Ladder(cfg, run, paths, kind, workers)
    calib = ladder.calib()
    for calibration in calibrations or cfg["quant"]["calibrations"]:
        ladder.row(calibration, ptq_espdl.ladder(LADDER) | {"calibration": calibration}, calib)
    return ladder.path


def confirm(cfg: dict, run: Path, paths: dict, kind: str, rows: list[str], workers: int) -> Path:
    """Each of rows, its graph from <input>/<row>/graph.native, streamed over quant.confirm_sessions val sessions
    against float and held to the gate, into <run>/int8/<input>/confirm.yaml beside the rows it holds on the same
    sessions: forty sessions part rows a few clips apart, under a point of the gate (afe/vad.md section 9)."""
    q = cfg["quant"]
    threshold = float(q["threshold"][kind])
    net, window = model.load(run / MODEL_FILE), model.window(run / MODEL_FILE)
    sessions = drawn_sessions(cfg, run, paths, CONFIRM, workers)
    mags = [silero_front.stream(heard_samples(s, kind), window) for s in sessions]
    want = [model.stream(net, m) for m in mags]
    float_figures = window_figures(sessions, decided(sessions, want, threshold), q)
    folder = run / INT8_DIR / kind
    path = folder / CONFIRM_FILE
    out = {"input": kind, "threshold": threshold, "sessions": len(sessions), "float": float_figures, "rows": {}}
    before = yaml.safe_load(path.read_text(encoding="utf-8")) if path.is_file() else {}
    if all(before.get(k) == out[k] for k in ("input", "threshold", "sessions", "float")):
        out["rows"] = before.get("rows", {})
    for name in rows:
        sim = ptq_espdl.Simulator(export_espdl.load_native(folder / name / GRAPH_FILE), cfg["esp_ppq_patches"])
        got = [simulated(sim, m) for m in mags]
        figures = window_figures(sessions, decided(sessions, got, threshold), q)
        out["rows"][name] = figures | gap_figures(want, got, threshold) | {"passes": passes(float_figures, figures, q)}
        print(name, out["rows"][name], flush=True)
        path.write_text(yaml.safe_dump(out | device.heard_ns(), sort_keys=False), encoding="utf-8")
    return path


def deploy(cfg: dict, run: Path, row: str) -> tuple[Path, Path]:
    """firmware/models/vad_silero/: the row's step graph as the board runs it, without test values, the pinned
    model's window as a WEIGHTS entry, and meta.json and the lock row with the row, its input and threshold. Refused
    for a row confirm.yaml does not pass, a threshold other than afe.yaml's vad.net_threshold, or a state coming back
    on another grid than it goes in (KEHOACH 3.10, 6.3)."""
    q = cfg["quant"]
    kind = q["input"]
    threshold = float(q["threshold"][kind])
    if threshold != afe.VAD_NET_THRESHOLD:
        raise ValueError(f"vad.yaml scores {kind} at {threshold}, afe.yaml's vad.net_threshold {afe.VAD_NET_THRESHOLD}")
    folder = run / INT8_DIR / kind
    path = folder / CONFIRM_FILE
    confirmed = yaml.safe_load(path.read_text(encoding="utf-8")) if path.is_file() else {}
    if confirmed.get("threshold") != threshold or not confirmed.get("rows", {}).get(row, {}).get("passes"):
        raise ValueError(f"{row}: no row of {path} passes at {threshold}; make vad-confirm ROWS={row} first")
    graph = export_espdl.load_native(folder / row / GRAPH_FILE)
    ins, outs = ptq_espdl.ports_of(graph)
    if [p.name for p in ins] != model.INPUTS or [p.name for p in outs] != model.OUTPUTS:
        raise ValueError(f"{row}: ports {ins} and {outs}, the branch's are {model.INPUTS} and {model.OUTPUTS}")
    for into, back in zip(ins[1:], outs[1:], strict=True):
        if into.exponent != back.exponent:
            raise ValueError(f"{row}: {into.name} goes in on another grid than {back.name} comes back on")
    with esp_ppq_patches.applied(cfg["esp_ppq_patches"]):
        built = export_espdl.export(
            graph, folder / row / "deploy" / f"{DEPLOYED}.espdl", int16_lut_step=export_espdl.NO_INT16_TABLES
        )
    target = update_lock.MODELS / DEPLOYED
    target.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(built, target / built.name)
    (target / WINDOW_FILE).write_bytes(model.window(run / MODEL_FILE).astype("<f4").tobytes())
    fields = {"backend": NET, "row": f"{kind}/{row}", "input": kind, "threshold": threshold}
    files = [
        update_lock.Deployed(target / built.name, DEPLOYED, "espdl"),
        update_lock.Deployed(target / WINDOW_FILE, DEPLOYED, "weights"),
    ]
    return update_lock.record(DEPLOYED, run, files, fields)


def graph_ops(net: model.SileroBody, calib: list[tuple[torch.Tensor, ...]], work: Path, rtol: float) -> list[str]:
    """The names ESP-PPQ gives the network's operations: those of its ONNX export, constants left out."""
    import onnx

    from srpipe.compress.quant import onnx_export

    first = tuple(t.numpy() for t in calib[0])
    path = onnx_export.checked(net, first, work / "ops.onnx", rtol, model.INPUTS, model.OUTPUTS)
    return [n.name for n in onnx.load(str(path)).graph.node if n.op_type != "Constant"]


def int16_ops(spec, ladder: Ladder, calib: list[tuple[torch.Tensor, ...]]) -> list[str]:
    """A row's int16 operations: every operation for "all", else the names given."""
    if spec != "all":
        return list(spec)
    return graph_ops(ladder.net, calib, ladder.folder, ptq_espdl.ladder(LADDER)["onnx_rtol"])


def mixed(cfg: dict, run: Path, paths: dict, kind: str, calibration: str, workers: int, kinds: list[str]) -> Path:
    """Rung 3 on calibration's graph, the rows of each of kinds (MIXED_KINDS): tops, a row int16_top<k> for each k of
    quant.int16_tops, int16 on the k operations ESP-PPQ's per-layer error ranks worst; int16, a row for each of
    quant.int16_rows, a state's error building over the chunks where a ranking on one chunk does not see it; luts,
    those again at every step of quant.lut_steps; w8a16, a row for each of quant.w8a16_rows at quant.lut_step and at
    every step of quant.lut_steps."""
    unknown = sorted(set(kinds) - set(MIXED_KINDS))
    if unknown:
        raise ValueError(f"row kinds {unknown}, known {MIXED_KINDS}")
    q = cfg["quant"]
    ladder = Ladder(cfg, run, paths, kind, workers)
    calib = ladder.calib()
    base = ptq_espdl.ladder(LADDER) | {"calibration": calibration}
    if "tops" in kinds:
        graph = export_espdl.load_native(ladder.folder / calibration / GRAPH_FILE)
        # ESP-PPQ keeps every batch of its per-layer analysis in memory and warns past 1,024: an even spread of them.
        ranked = mixed_espdl.ranked_layers(graph, [list(t) for t in calib[:: max(1, len(calib) // RANK_BATCHES)]])
        print("ranked", ranked, flush=True)
        for name, ops in mixed_espdl.int16_rows(ranked, q["int16_tops"]).items():
            ladder.row(f"{calibration}_{name}", base | {"int16_ops": ops}, calib)
    named = {name: int16_ops(spec, ladder, calib) for name, spec in q["int16_rows"].items()}
    if "int16" in kinds:
        for name, ops in named.items():
            ladder.row(f"{calibration}_int16_{name}", base | {"int16_ops": ops}, calib)
    if "luts" in kinds:
        for step, (name, ops) in itertools.product(q["lut_steps"], named.items()):
            ladder.row(f"{calibration}_int16_{name}_lut{step}", base | {"int16_ops": ops}, calib, step)
    if "w8a16" in kinds:
        every = int16_ops("all", ladder, calib)
        for (name, narrow), step in itertools.product(q["w8a16_rows"].items(), [q["lut_step"], *q["lut_steps"]]):
            rungs = base | {"int16_ops": [op for op in every if op not in narrow], "w8a16_ops": list(narrow)}
            suffix = "" if step == q["lut_step"] else f"_lut{step}"
            ladder.row(f"{calibration}_w8a16_{name}{suffix}", rungs, calib, step)
    return ladder.path


def timing(cfg: dict, run: Path, paths: dict, workers: int) -> Path:
    """<run>/int8/timing/graph.native: the network quantised under quant.yaml's timing rungs on the ladder's
    calibration, with quant.timing_int16 at 16 bits and quant.timing_w8a16 of them over 8-bit weights, quick to make,
    its time on the chip the chosen row's own (KEHOACH 3.14 step 2.1)."""
    ladder = Ladder(cfg, run, paths, cfg["quant"]["input"], workers)
    folder = run / INT8_DIR / ptq_espdl.TIMING_ROW
    calib = ladder.calib()
    narrow = cfg["quant"]["timing_w8a16"]
    wide = [op for op in int16_ops(cfg["quant"]["timing_int16"], ladder, calib) if op not in narrow]
    rungs = ptq_espdl.timing_rungs(LADDER) | {"int16_ops": wide, "w8a16_ops": list(narrow)}
    graph = quantise(ladder.net, calib, folder, rungs, cfg["esp_ppq_patches"], cfg["quant"]["lut_step"])
    return export_espdl.save_native(graph, folder / GRAPH_FILE)


def same_int8(
    cfg: dict, run: Path, paths: dict, against: str, calibration: str | None, workers: int
) -> tuple[int, float] | None:
    """(off, worst) of ptq_espdl.same_integers for model.py's network as it stands and at commit against, both
    quantised under the ladder's rungs on quant.check_chunks calibration chunks and compared on as many val chunks;
    None when model.py is the commit's (KEHOACH 3.14 step 2.4)."""
    old = ptq_espdl.at_commit(Path(model.__file__), model.__name__, against)
    if old is None:
        return None
    import tempfile

    count = cfg["quant"]["check_chunks"]
    ladder = Ladder(cfg, run, paths, cfg["quant"]["input"], workers)
    calib = ladder.calib()[:count]
    rungs = ptq_espdl.ladder(LADDER) | ({"calibration": calibration} if calibration else {})
    outs = []
    for net in (old.load(run / MODEL_FILE), model.load(run / MODEL_FILE)):
        with tempfile.TemporaryDirectory() as work:
            graph = quantise(net, calib, Path(work), rungs, cfg["esp_ppq_patches"], cfg["quant"]["lut_step"])
        sim = ptq_espdl.Simulator(graph, cfg["esp_ppq_patches"])
        h, c = model.zero_state()
        flat = []
        for m in ladder.row_mags[0][:count]:
            p, h, c = sim.run(model.as_input(m), h, c)
            flat.append(np.concatenate([p.ravel(), h.ravel(), c.ravel()]))
        outs.append(np.stack(flat))
    return int((outs[0] != outs[1]).sum()), float(np.abs(outs[0] - outs[1]).max())


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("import", help="silero-vad's pinned 16 kHz ONNX as a run under artifacts/vad/runs")
    commands = {
        "ptq": "rung 2: each calibration against float into <run>/int8/<input>/",
        "mixed": "rung 3: int16 on the worst operations of one calibration's graph",
        "timing": "the timing row: a quick graph that times the chip as the ladder's rows",
        "same-int8": "whether a rewrite of the network keeps every integer under the rungs",
        "confirm": "rows of the ladder held to float on quant.confirm_sessions val sessions",
        "deploy": "a row confirm.yaml passes, with the front end's window, into firmware/models",
    }
    for name, text in commands.items():
        p = sub.add_parser(name, help=text)
        p.add_argument("run", type=Path, help="a run directory of python -m srpipe.tasks.vad.quant import")
        p.add_argument("--workers", type=int, default=4, help="processes simulating the drawn sessions")
        if name in ("ptq", "mixed", "confirm"):
            p.add_argument("--input", choices=INPUTS, help="what the network reads; quant.input otherwise")
        if name == "confirm":
            p.add_argument("--rows", nargs="+", required=True, help="rows of <run>/int8/<input>/ladder.yaml")
        if name == "deploy":
            p.add_argument("--row", required=True, help="a row of <run>/int8/<quant.input>/confirm.yaml")
        if name == "ptq":
            p.add_argument("--calibrations", nargs="+", help="only these of quant.calibrations: a ladder goes on")
        if name in ("mixed", "same-int8"):
            p.add_argument("--calibration", required=name == "mixed", help="one of quant.calibrations")
        if name == "mixed":
            p.add_argument("--kinds", nargs="+", default=MIXED_KINDS, help=f"only these of {MIXED_KINDS}")
        if name == "same-int8":
            p.add_argument("--against", default="HEAD", help="the commit whose network code the edited one is held to")
    args = parser.parse_args(argv)
    cfg = load_yaml(CONFIG)
    if args.command == "import":
        print(import_run(cfg))
        return 0
    paths = data_paths()
    if args.command == "ptq":
        print(ptq(cfg, args.run, paths, args.input or cfg["quant"]["input"], args.calibrations, args.workers))
    elif args.command == "mixed":
        kind = args.input or cfg["quant"]["input"]
        print(mixed(cfg, args.run, paths, kind, args.calibration, args.workers, args.kinds))
    elif args.command == "confirm":
        print(confirm(cfg, args.run, paths, args.input or cfg["quant"]["input"], args.rows, args.workers))
    elif args.command == "timing":
        print(timing(cfg, args.run, paths, args.workers))
    elif args.command == "deploy":
        for path in deploy(cfg, args.run, args.row):
            print(path)
    else:
        found = same_int8(cfg, args.run, paths, args.against, args.calibration, args.workers)
        return ptq_espdl.same_int8_verdict(found, args.against)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
