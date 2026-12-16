"""The board probe of the ctc net (E11-T12, E11-T19). Run: python -m srpipe.tasks.command.ctc.probe [--run <run>
--row <row>] [--net-only]. It writes what ai_engine/test_apps/unit runs on board B: the first stack's layer and the
net, seeded random or the graph of a row of a trained run's ladder (quant.py), with each step's int8 input and output
from the whole-sequence simulation; the decision of the default commands (E11-T13); and windows of raw features
through the command calls, each with the decision Python takes on its int8 simulation.
"""

from __future__ import annotations

import argparse
import json
import math
import re
import struct
from collections.abc import Callable
from pathlib import Path

import numpy as np
import torch
from torch import nn

from srpipe.compress.quant import esp_ppq_patches, espdl_replay, export_espdl, ptq_espdl
from srpipe.core.audio_io import to_float
from srpipe.core.config import CONFIGS, ML_ROOT, data_paths, device_of, load_yaml
from srpipe.dsp.spec import spk_fbank, swift_dims, swift_front
from srpipe.dsp.spec.mel import Mel, MelConfig
from srpipe.dsp.spec.stft import Stft
from srpipe.export import pack_models, update_lock
from srpipe.generated import grid, listen, speaker
from srpipe.scenes import device
from srpipe.scenes import speaker as survey
from srpipe.tasks import command
from srpipe.tasks.command import ctc
from srpipe.tasks.command import eval as gate
from srpipe.tasks.command.ctc import quant
from srpipe.tasks.command.ctc.model import encoder
from srpipe.tasks.command.ctc.postproc import ctc_score
from srpipe.tasks.speaker import quant as spk
from srpipe.tasks.speaker.postproc import score

PROBE_DIR = ML_ROOT.parent / "firmware" / "components" / "ai_engine" / "test_apps" / "unit" / "main" / "probe"
MODELS_FILE, STREAMS_FILE, DECIDE_FILE = "ctc_models.bin", "ctc_streams.bin", "ctc_decide.bin"
WINDOWS_FILE = "ctc_windows.bin"
LAYER_ENTRY, NET_ENTRY = "ctc_lay", quant.ENTRY
# Count; then a record a net: entry name, hops a step, input dims, outputs a step, steps, input and output exponents,
# then each step's int8 input, then each step's int8 output, in esp-dl's layout of each, padded to four bytes.
STREAMS_HEAD = struct.Struct("<4sI")
STREAMS_MAGIC = b"SRCT"
RECORD = struct.Struct("<16sIIIIii")
# Magic, features a hop, windows, reject, margin, commands, most variants, longest variant, hops a chunk; then the
# packed lexicon; then from a four-byte boundary each window's hops, its raw features and its DECISION_RECORD.
WINDOWS_HEAD = struct.Struct("<4sHHHHBBBB")
WINDOWS_MAGIC = b"SRCW"
GATE_FILE, GATE_LABELS = "ctc_gate_{}.bin", "ctc_gate.json"
GATE_PARTITION = "voice"  # a round's record, sized by partitions_unit.csv
# WINDOWS_HEAD's fields, the input exponent and the index of the record's first window; the mean then the std of each
# feature; the lexicon; then from a four-byte boundary each window's hops, int8 input padded to four, DECISION_RECORD.
GATE_HEAD = struct.Struct("<4sHHHHBBBBbxH")
GATE_MAGIC = b"SRCG"
# ESP-PPQ's helper.save heads an .espdl with "EDL2", the encryption flag, the length and four pad bytes.
ESPDL_HEAD_BYTES = 16
LISTEN_DIR = ML_ROOT.parent / "firmware" / "components" / "svc_listen" / "test_apps" / "unit" / "main" / "probe"
LISTEN_PARTITIONS = ("models_1", "voice")  # a round's records, sized by partitions_unit.csv
# Magic, sessions, commands, reject, margin, speaker flags, the roster's one id; each command's id and text NUL-ended,
# padded to four; then a session: SESSION_HEAD, vad a bit a hop padded to four, its segments of samples, its windows.
SPEAKER_ID_BYTES = 10  # spk_, 3 to 5 digits, NUL: APP_SPEAKER_ID_BYTES
LISTEN_HEAD = struct.Struct(f"<4sHHHHHxx{SPEAKER_ID_BYTES}s")
LISTEN_MAGIC = b"SRLS"
SPEAKER_ON, SPEAKER_AFRESH = 1, 2  # check on; voiceprint erased first (KEHOACH 3.17)
SESSION_HEAD = struct.Struct("<IHHHxx")  # hops, segments, windows, an enrolment starting ahead of it
SEGMENT_HEAD = struct.Struct("<II")  # first hop, hops; their int16 samples follow
WINDOW_RECORD = struct.Struct("<IIhHHHHhhBB")  # hops, decision, milli-z or count, cosine, code, noise bin
NO_CHECK, PASSED, STOPPED, UNENROLLED, ENROLLING = range(5)  # a window's speaker code


def stored_test(espdl: Path) -> tuple[tuple[tuple[int, ...], bytes], tuple[tuple[int, ...], bytes]]:
    """The test input and output ESP-PPQ stored in an .espdl for model->test(), as dims and int8 bytes, both in the
    layout esp-dl holds the tensors in."""
    from esp_ppq.parser.espdl.FlatBuffers.Dl.Model import Model

    graph = Model.GetRootAs(espdl.read_bytes()[ESPDL_HEAD_BYTES:], 0).Graph()

    def dims_and_bytes(tensor) -> tuple[tuple[int, ...], bytes]:
        dims = tuple(int(d) for d in tensor.DimsAsNumpy())
        raw = b"".join(tensor.RawData(j).BytesAsNumpy().tobytes() for j in range(tensor.RawDataLength()))
        return dims, raw[: math.prod(dims)]

    return dims_and_bytes(graph.TestInputsValue(0)), dims_and_bytes(graph.TestOutputsValue(0))


def step_perm(channels: int, per_step: int, dims: tuple[int, ...]) -> tuple[int, ...]:
    """The axes that take a step from ONNX's (1, channels, time) to esp-dl's dims of it: kept, or time first."""
    if channels == per_step and channels > 1:
        raise ValueError(f"a step of {per_step} x {channels} reads the same in both layouts")
    for perm in ((0, 1, 2), (0, 2, 1)):
        if tuple((1, channels, per_step)[a] for a in perm) == dims:
            return perm
    raise ValueError(f"esp-dl holds a (1, {channels}, {per_step}) step as {dims}")


def steps_in_layout(x: np.ndarray, per_step: int, perm: tuple[int, ...]) -> bytes:
    """x (1, channels, time) as the int8 of one step after another, each with its axes in perm's order."""
    steps = (x[..., s : s + per_step] for s in range(0, x.shape[-1], per_step))
    return b"".join(np.ascontiguousarray(step.transpose(perm)).tobytes() for step in steps)


def probe_net(graph, name: str, step_hops: int, cfg: dict, work: Path, probe_x: np.ndarray) -> tuple[bytes, bytes]:
    """The .espdl of graph streamed step_hops at a time, and its record: every step's int8 input and output over
    probe_x (1, dims, hops), which the file itself gives when espdl_replay runs it as the chip does."""
    dims = probe_x.shape[1]
    io = ptq_espdl.io_of(graph)
    x_int8 = ptq_espdl.to_int8(probe_x, io.input_exponent)
    x = x_int8.astype(np.float32) * np.float32(2.0**io.input_exponent)
    y = ptq_espdl.Simulator(graph, cfg["esp_ppq_patches"])(x)
    y_int8 = ptq_espdl.to_int8(y, io.output_exponent)
    if not np.array_equal(y_int8.astype(np.float32) * np.float32(2.0**io.output_exponent), y):
        raise ValueError(f"{name}: the simulated output is not on the int8 grid of its exponent")
    steps = probe_x.shape[2] // step_hops
    frames_per_step = y.shape[2] // steps
    with esp_ppq_patches.applied(cfg["esp_ppq_patches"]):
        espdl = export_espdl.export(
            graph,
            work / name / f"{name}.espdl",
            streaming_input_shape=[1, dims, step_hops],
            test_input=x[..., :step_hops],
        )
    espdl_replay.check(espdl, graph, x_int8, y_int8, step_hops)
    (in_dims, in_test), (out_dims, out_test) = stored_test(espdl)
    x_steps = steps_in_layout(x_int8, step_hops, step_perm(dims, step_hops, in_dims))
    y_steps = steps_in_layout(y_int8, frames_per_step, step_perm(y.shape[1], frames_per_step, out_dims))
    # ESP-PPQ ran the first step alone for model->test(): equal bytes prove the layout and the int8 graph's causality.
    if x_steps[: len(in_test)] != in_test or y_steps[: len(out_test)] != out_test:
        raise ValueError(f"{name}: the first step differs from the test values ESP-PPQ stored for model->test()")
    outputs = frames_per_step * y.shape[1]
    head = RECORD.pack(name.encode("ascii"), step_hops, dims, outputs, steps, io.input_exponent, io.output_exponent)
    body = x_steps + y_steps
    return espdl.read_bytes(), head + body + b"\0" * (-len(body) % 4)


def draw_norm_scales(model: nn.Module, low: float, high: float) -> nn.Module:
    """Norm scales drawn as training leaves them: a scale of exactly one drops out of the ONNX graph, and ESP-PPQ then
    leaves the norm an int8 chain instead of fusing it."""
    for norm in (m for m in model.modules() if isinstance(m, tuple(encoder.NORMS.values()))):
        drawn_scale = torch.empty(1).uniform_(low, high)
        with torch.no_grad():
            if isinstance(norm, encoder.BiasNorm):
                norm.log_scale.copy_(drawn_scale.log())
                norm.bias.uniform_(-high, high)
            else:
                norm.scale.copy_(drawn_scale)
    return model


def moved_off_zero(model: nn.Module, std: float) -> nn.Module:
    """Every learnt tensor that starts at zero drawn small, as training leaves it: onnxsim drops an op whose constant
    does nothing, and the chip would be timed on a smaller net."""
    with torch.no_grad():
        for p in model.parameters():
            if p.requires_grad and not torch.any(p):
                p.normal_(std=std)
    return model


def drawn(cfg: dict, dims: int, count: int) -> list[np.ndarray]:
    """count random inputs (1, dims, probe hops) of the probe's seed, as normalised features stand."""
    p = cfg["probe"]
    rng = np.random.default_rng(p["seed"])
    return [rng.normal(p["input_mean"], p["input_std"], (1, dims, p["hops"])).astype(np.float32) for _ in range(count)]


def random_windows(cfg: dict, mean: np.ndarray, std: np.ndarray) -> list[np.ndarray]:
    """Windows of random raw features with the probe's seed, standing as normalised ones: the longest LENH keeps, one
    hop, one chunk, and lengths drawn between."""
    p = cfg["probe"]
    rng = np.random.default_rng(p["seed"])
    longest = listen.WINDOW_HOPS
    lengths = [longest, 1, cfg["chunk_hops"], *rng.integers(2, longest, p["command"]["windows"] - 3)]
    return [rng.normal(mean, std, (int(n), len(mean))).astype(np.float32) for n in lengths]


def command_windows(cfg: dict, graph, model: encoder.CtcNet, norm: tuple, windows: list[np.ndarray]) -> bytes:
    """Raw feature windows (hops, features) as ai_engine_command_{begin,step,score} take them on board B, each with
    the decision Python takes on the int8 simulation of the window, laid out as WINDOWS_HEAD says."""
    mean, std = norm
    reject, margin = cfg["quant"]["reject"], cfg["eval"]["margin"]
    lexicon = ctc_score.default_lexicon()
    (commands, most, longest), packed = ctc_score.packed_lexicon(lexicon)
    int8 = quant.Int8Net(graph, cfg["quant"]["hops"], mean, std, model, cfg["esp_ppq_patches"])
    sizes = (commands, most, longest, cfg["chunk_hops"])
    body = WINDOWS_HEAD.pack(WINDOWS_MAGIC, len(mean), len(windows), reject, margin, *sizes)
    body += packed + b"\0" * (-(WINDOWS_HEAD.size + len(packed)) % 4)
    per_frames = ctc_score.window_frames(model.front.hop_stride)
    for x in windows:
        logits = int8(torch.from_numpy(((x - mean) / std).T[None].astype(np.float32))).numpy()[0]
        frames = -(-len(x) // model.front.hop_stride)
        q = ptq_espdl.to_int8(logits[:, :frames], int8.io.output_exponent)
        log_probs = ctc_score.frame_log_probs(q, int8.io.output_exponent)
        decision, _ = ctc_score.decide(log_probs, lexicon, reject, margin, per_frames)
        body += struct.pack("<I", len(x)) + np.ascontiguousarray(x, dtype="<f4").tobytes()
        body += ctc_score.DECISION_RECORD.pack(*decision.tolist())
    return body


def gate_rounds(
    cfg: dict, graph, model: encoder.CtcNet, norm: tuple, windows: list[np.ndarray], room: int
) -> list[bytes]:
    """Every Gate 3 window as its int8 input, the normalised features on the graph's input grid that _step quantises
    raw features to, each with the decision Python takes on the int8 simulation; in order, packed into records of at
    most room bytes, each laid out as GATE_HEAD says with the index of its first window. The test rebuilds raw
    features with the mean and std each record carries, so the chip sees the same int8."""
    mean, std = norm
    reject, margin = cfg["quant"]["reject"], cfg["eval"]["margin"]
    lexicon = ctc_score.default_lexicon()
    (commands, most, longest), packed = ctc_score.packed_lexicon(lexicon)
    int8 = quant.Int8Net(graph, cfg["quant"]["hops"], mean, std, model, cfg["esp_ppq_patches"])
    e = int8.io.input_exponent
    sizes = (commands, most, longest, cfg["chunk_hops"])
    per_frames = ctc_score.window_frames(model.front.hop_stride)
    records = []
    for x in windows:
        normalised = ((x - mean) / std).T[None].astype(np.float32)
        logits = int8(torch.from_numpy(normalised)).numpy()[0]
        frames = -(-len(x) // model.front.hop_stride)
        q = ptq_espdl.to_int8(logits[:, :frames], int8.io.output_exponent)
        log_probs = ctc_score.frame_log_probs(q, int8.io.output_exponent)
        decision, _ = ctc_score.decide(log_probs, lexicon, reject, margin, per_frames)
        hops = np.ascontiguousarray(ptq_espdl.to_int8(normalised, e)[0].T).tobytes()
        record = struct.pack("<I", len(x)) + hops + b"\0" * (-len(hops) % 4)
        records.append(record + ctc_score.DECISION_RECORD.pack(*decision.tolist()))
    common = np.concatenate([mean, std]).astype("<f4").tobytes() + packed
    common += b"\0" * (-(GATE_HEAD.size + len(common)) % 4)
    rounds, at = [], 0
    while at < len(records):
        taken, used = [], GATE_HEAD.size + len(common)
        while at + len(taken) < len(records) and used + len(records[at + len(taken)]) <= room:
            used += len(records[at + len(taken)])
            taken.append(records[at + len(taken)])
        if not taken:
            raise ValueError(f"gate window {at} alone does not fit {room} bytes")
        head = GATE_HEAD.pack(GATE_MAGIC, len(mean), len(taken), reject, margin, *sizes, e, at)
        rounds.append(head + common + b"".join(taken))
        at += len(taken)
    return rounds


def probe(
    cfg: dict,
    out: Path,
    work: Path,
    run: Path | None = None,
    row: str | None = None,
    hearing=quant.LEARNT,
    net_only: bool = False,
    in_flash: bool = False,
) -> tuple[Path, ...]:
    """Write out/ctc_models.bin and out/ctc_streams.bin: the net a chunk a step and the first stack's layer a frame a
    step, when it reads neither pitch nor the rest of its chunk. net_only stops there; else also out/ctc_decide.bin, the
    default commands' decision, and out/ctc_windows.bin, windows through the command calls. With run the net is row's
    graph in its ladder of hearing, on a test sentence and board windows, all of Gate 3's in out/ctc_gate_<round>.bin
    and out/ctc_gate.json; without it cfg's, rewritten for a deploy on random weights. in_flash: ADR-0028."""
    if cfg["probe"]["hops"] % cfg["chunk_hops"] or cfg["quant"]["hops"] % cfg["chunk_hops"]:
        raise ValueError(f"probe and quant hops must be multiples of chunk_hops {cfg['chunk_hops']}")
    scales, p, rungs = cfg["probe"]["norm_scale"], cfg["probe"], ptq_espdl.ladder(quant.LADDER)
    torch.manual_seed(p["seed"])
    one_layer = draw_norm_scales(encoder.layer(cfg, cfg["model"]["stacks"][0]["kernel"]), *scales)
    *layer_calib, layer_x = drawn(cfg, cfg["model"]["width"], p["calib_sequences"] + 1)
    if run is None:
        torch.manual_seed(p["seed"])
        net = quant.as_deployed(moved_off_zero(draw_norm_scales(encoder.build(cfg), *scales), p["zero_std"]).eval())
        *net_calib, net_x = drawn(cfg, encoder.n_dims(cfg), p["calib_sequences"] + 1)
        dims = encoder.n_dims(cfg)
        norm = (np.full(dims, p["input_mean"], np.float32), np.full(dims, p["input_std"], np.float32))
        windows = random_windows(cfg, *norm)
        listen_hash = listen.HASH
    else:
        trained = hearing.net(run, data_paths())
        listen_hash = trained.cfg.get("listen_hash", 0)
        net, net_x, norm = trained.model, quant.test_sentence(cfg, trained), (trained.mean, trained.std)
        if not net_only:
            sessions = quant.board_windows(cfg, trained, data_paths())
            board = [x for scored in sessions for x in scored.decided]
            expected = [{"session": s.session, "expected": s.expected} for s in sessions for _ in s.decided]
            names = trained.names
            windows = board[:: max(1, len(board) // p["command"]["windows"])][: p["command"]["windows"]]
    fixes = cfg["esp_ppq_patches"]
    built = []
    if not cfg["model"]["pitch_every_layer"] and encoder.build(cfg).chunk_multiple < cfg["chunk_hops"]:
        layer_graph = quant.quantized(
            one_layer, [torch.from_numpy(c) for c in layer_calib], work / LAYER_ENTRY, rungs, fixes
        )
        built.append((LAYER_ENTRY, probe_net(layer_graph, LAYER_ENTRY, 1, cfg, work, layer_x)))
    if run is None:
        net_graph = quant.quantized(net, [torch.from_numpy(c) for c in net_calib], work / NET_ENTRY, rungs, fixes)
    else:
        net_graph = export_espdl.load_native(hearing.folder(run) / row / quant.GRAPH_FILE)
    built.append((NET_ENTRY, probe_net(net_graph, NET_ENTRY, cfg["chunk_hops"], cfg, work, net_x)))
    out.mkdir(parents=True, exist_ok=True)
    image = out / MODELS_FILE
    flags = {NET_ENTRY: pack_models.IN_FLASH if in_flash else 0}
    entries = [pack_models.Entry(name, "espdl", espdl, flags.get(name, 0)) for name, (espdl, _) in built]
    entries.append(pack_models.Entry(NET_ENTRY, "norm", np.concatenate(norm).astype("<f4").tobytes()))
    image.write_bytes(pack_models.pack(entries, listen_hash=listen_hash))
    streams = out / STREAMS_FILE
    streams.write_bytes(STREAMS_HEAD.pack(STREAMS_MAGIC, len(built)) + b"".join(record for _, (_, record) in built))
    for name, (espdl, _) in built:
        print(f"{name}: {len(espdl)} bytes of .espdl")
    if net_only:
        return image, streams
    decide = out / DECIDE_FILE
    decide.write_bytes(ctc_score.probe_record(cfg))
    command = out / WINDOWS_FILE
    command.write_bytes(command_windows(cfg, net_graph, net, norm, windows))
    labels = out / GATE_LABELS
    for stale in out.glob(GATE_FILE.format("*")):
        stale.unlink()
    if run is None:
        labels.unlink(missing_ok=True)
        return image, streams, decide, command
    room = pack_models.partition_bytes(GATE_PARTITION, pack_models.UNIT_PARTITIONS)
    rounds = []
    for k, body in enumerate(gate_rounds(cfg, net_graph, net, norm, board, room)):
        rounds.append(out / GATE_FILE.format(k))
        rounds[-1].write_bytes(body)
    labels.write_text(json.dumps({"names": names, "windows": expected}, ensure_ascii=False), encoding="utf-8")
    return image, streams, decide, command, *rounds, labels


def listen_session(
    clean: np.ndarray, vad: np.ndarray, decided_of: Callable, pitch_of: Callable, mel: Mel
) -> tuple[list[list[int]], list[tuple[int, int]], list[list[int]], list[int]]:
    """A board session with the silence eval.heard_rows puts after it, as svc_listen's test feeds it: the segments of
    every hop a command window reads and the hop ahead of it, which the STFT of the window's first hop overlaps, each
    window with the decision decided_of(window) takes, and its utterance's first vad hop; hops outside the segments
    are fed as zeros, which no window's log-mel reads. The windows' log-mel and pitch are computed afresh over that fed
    stream, as svc_listen does after the jump in seq the test puts between sessions."""
    hop, spans = grid.HOP_SAMPLES, device.utterances(vad)
    ranges = device.command_cut(spans)
    segments: list[list[int]] = []
    for start, end in ranges:
        first = max(start - 1, 0)
        if segments and first <= segments[-1][1] + 1:
            segments[-1][1] = max(segments[-1][1], end)
        else:
            segments.append([first, end])
    fed = np.zeros_like(clean)
    for first, last in segments:
        fed[first * hop : (last + 1) * hop] = clean[first * hop : (last + 1) * hop]
    stft = Stft()
    features = np.stack([mel.log(stft.analyze(to_float(h))) for h in fed.reshape(-1, hop)]).astype(np.float32)
    windows = gate.ctc_windows(features, pitch_of(fed), spans)
    return segments, ranges, [list(decided_of(x)) for x in windows], [first for first, _ in spans]


def session_body(
    clean: np.ndarray,
    vad: np.ndarray,
    laid: tuple[list[list[int]], list[tuple[int, int]], list[list[int]], list[int]],
    speaker_of: list[tuple[int, int, int, int]],
    enrol: bool,
) -> bytes:
    """The session's record as svc_listen's test reads it: SESSION_HEAD, vad, segments, then each window with its
    decision and the speaker check's value, cosine, code and noise bin (KEHOACH 3.17, ADR-0024)."""
    segments, ranges, decisions, _ = laid
    hop = grid.HOP_SAMPLES
    body = SESSION_HEAD.pack(len(vad), len(segments), len(ranges), int(enrol))
    body += np.packbits(vad.astype(np.uint8), bitorder="little").tobytes()
    body += b"\0" * (-len(body) % 4)
    for first, last in segments:
        samples = clean[first * hop : (last + 1) * hop].astype("<i2")
        body += SEGMENT_HEAD.pack(first, last + 1 - first) + samples.tobytes()
    for (start, end), decided, checked in zip(ranges, decisions, speaker_of, strict=True):
        body += WINDOW_RECORD.pack(start, end, *decided, *checked)
    return body


def round_layout(sizes: list[int], rooms: list[int]) -> list[list[list[int]]]:
    """Per round, per partition of rooms bytes, the indices of the session bodies of sizes it holds: each partition
    takes the next sessions while they fit. Refused when a session fits no partition."""
    rounds, at = [], 0
    while at < len(sizes):
        parts, start = [], at
        for room in rooms:
            taken: list[int] = []
            while at < len(sizes) and sum(sizes[i] for i in taken) + sizes[at] <= room:
                taken.append(at)
                at += 1
            parts.append(taken)
        if at == start:
            raise ValueError(f"session {at} takes {sizes[at]} bytes, more than any partition holds")
        rounds.append(parts)
    return rounds


def accepted_of(laid: tuple) -> list[int]:
    """The windows of a laid-out session its decision takes as a command, the ones the speaker check sees."""
    return [w for w, decided in enumerate(laid[2]) if decided[0] != ctc_score.REJECTED]


def enrolment_session(sessions: list[tuple], laid: list[tuple], rounds: list[list[list[int]]]) -> int:
    """The first session of the survey's owner in its enrolment group whose round, from it on, holds
    speaker.ENROL_COMMANDS commands: the board starts every round afresh, an enrolment left open with it."""
    owner = load_yaml(CONFIGS / load_yaml(spk.CONFIG)["source"]["survey"])["owner"]
    group = f"{owner['enrol']['date']} {owner['enrol']['distance_cm']}"
    for held in ([k for part in parts for k in part] for parts in rounds):
        for n, k in enumerate(held):
            row = sessions[k][0]
            if row["spk"] != owner["spk"] or f"{row['session'][:8]} {row['distance_cm']}" != group:
                continue
            if sum(len(accepted_of(laid[j])) for j in held[n:]) >= speaker.ENROL_COMMANDS:
                return k
    raise ValueError(f"no session of {owner['spk']} in {group} has {speaker.ENROL_COMMANDS} commands left in its round")


def noise_bin_of(clean: np.ndarray, layout: tuple, w: int, edges: list[np.float32]) -> int:
    """The noise bin svc_listen gives window w of a laid-out session: its samples summed squared over the lead ahead of
    its utterance's first vad hop and over the rest, against edges (ADR-0024)."""
    (start, end), first = layout[1][w], layout[3][w]
    pcm = clean[start * grid.HOP_SAMPLES : (end + 1) * grid.HOP_SAMPLES]
    return score.noise_bin(*score.noise_energies(pcm, max(0, first - start)), edges)


def speaker_checks(sessions: list[tuple], laid: list[tuple], enrol_at: int) -> list[list[tuple[int, int, int, int]]]:
    """Each window's (value, cosine, code, noise bin) as svc_listen checks it with the check on from the replay's start
    and the owner alone on the roster, their voiceprint erased: a command ahead of session enrol_at is UNENROLLED, the
    first speaker.ENROL_COMMANDS from it on enrol, the value counting them; every later one is scored with the best
    over the one voiceprint by AS-norm over the deployed cohort's top, the value its thousandths, at the lock's
    threshold for one in the window's noise bin, on the chip's path (KEHOACH 3.17, ADR-0023, ADR-0024)."""
    lock = json.loads(update_lock.LOCK.read_text(encoding="utf-8"))["models"][spk.BRANCH]
    run = ML_ROOT / "artifacts" / spk.BRANCH / "runs" / lock["run"]
    graph_file = run / spk.INT8_DIR / lock["row"] / spk.GRAPH_FILE
    patches, quiet = load_yaml(spk.CONFIG)["esp_ppq_patches"], [int(t) for t in lock["threshold"]["milli_z"]]
    noise = lock["threshold"].get("noise", {})
    edges = [np.float32(e) for e in noise.get("edges", [0.0] * pack_models.NOISE_EDGES)]
    noisy = noise.get("milli_z", [[0] * pack_models.NOISE_EDGES] * pack_models.SPEAKERS)
    front = spk_fbank.SpkFbank(spk_fbank.contract_config())
    checked = [(k, w) for k in range(enrol_at, len(sessions)) for w in accepted_of(laid[k])]
    found = [survey.Window("board", "", survey.window_of(sessions[k][1], *laid[k][1][w])) for k, w in checked]
    units, _ = spk.chip_units(graph_file, patches, found, front, spk.load_wrap(run))
    unit_of = dict(zip(checked, units, strict=True))
    enrolling = checked[: speaker.ENROL_COMMANDS]
    voiceprint = score.voiceprint([unit_of[x] for x in enrolling])
    cohort, top = spk.deployed_cohort(lock, len(voiceprint)), spk.deployed_top(lock)
    norms = [score.norm(voiceprint, cohort, top)]
    out = []
    for k, layout in enumerate(laid):
        codes = [(0, 0, NO_CHECK, 0)] * len(layout[1])
        for w in accepted_of(layout):
            if k < enrol_at:
                codes[w] = (0, 0, UNENROLLED, 0)
            elif (k, w) in enrolling:
                codes[w] = (enrolling.index((k, w)) + 1, 0, ENROLLING, 0)
            else:
                u = unit_of[(k, w)]
                z, _, cosine = score.best(u, [voiceprint], norms, score.norm(u, cohort, top))
                b = noise_bin_of(sessions[k][1], layout, w, edges)
                passes = score.accepts(z, score.threshold_of(quiet, noisy, 1, b))
                codes[w] = (z, cosine, PASSED if passes else STOPPED, b)
        out.append(codes)
    return out


def pitch_lag_hops(models: dict) -> int:
    """The most hops svc_listen's pitch dims trail a hop by with the lock's pitch model, none without one: the front's
    delay, the CNN's confidence delay, swift_dims's look-ahead and a call's frames less one (KEHOACH 3.11 step 3.4)."""
    if (pitch := models.get("pitch")) is None:
        return 0
    ahead = swift_dims.DimsConfig.of(listen.PITCH).right_frames
    return swift_front.DELAY_HOPS + pitch["delays"]["confidence"] + ahead + pitch["step_frames"] - 1


def listen_rounds(cfg: dict, out: Path, speaker_on: bool = False) -> list[Path]:
    """Every Gate 3 session through svc_listen as listen_session lays it out, pitch_lag_hops of silence more after it,
    decided by the locked command model's int8 simulation at quant.reject and eval.margin; sessions grouped into
    rounds, a round one record each in the partitions of LISTEN_PARTITIONS, as listen_<round>_<partition>.bin.
    speaker_on turns the speaker check on from the first round, its voiceprint erased, and enrols ahead of
    enrolment_session's session (speaker_checks). Refused while the lock holds a model of another listen.yaml, which
    ai_engine leaves off (KEHOACH 6.3)."""
    models = json.loads(update_lock.LOCK.read_text(encoding="utf-8"))["models"]
    lock = models["command"]
    if (learnt := lock.get("listen_hash")) != f"0x{listen.HASH:08x}":
        raise ValueError(f"the locked command learned on listen hash {learnt}, svc_listen cuts by 0x{listen.HASH:08x}")
    meta = json.loads((update_lock.MODELS / "command" / "meta.json").read_text(encoding="utf-8"))
    run = ML_ROOT / "artifacts" / "command_ctc" / "runs" / lock["run"]
    hearing = quant.hearing_of(meta)
    trained = hearing.net(run, data_paths())
    graph = export_espdl.load_native(hearing.folder(run) / meta["row"] / quant.GRAPH_FILE)
    int8 = quant.Int8Net(graph, cfg["quant"]["hops"], trained.mean, trained.std, trained.model, cfg["esp_ppq_patches"])
    reject, margin = cfg["quant"]["reject"], cfg["eval"]["margin"]
    lexicon, per_frames = ctc_score.default_lexicon(), ctc_score.window_frames(trained.model.front.hop_stride)
    pitch_of = device.pitch_of(device_of(trained.cfg)["pitch"])
    mel = Mel(MelConfig(**device_of(trained.cfg)["features"]))

    def decided_of(x: np.ndarray) -> list[int]:
        logits = int8(torch.from_numpy(((x - trained.mean) / trained.std).T[None].astype(np.float32))).numpy()[0]
        frames = -(-len(x) // trained.model.front.hop_stride)
        q = ptq_espdl.to_int8(logits[:, :frames], int8.io.output_exponent)
        log_probs = ctc_score.frame_log_probs(q, int8.io.output_exponent)
        return ctc_score.decide(log_probs, lexicon, reject, margin, per_frames)[0]

    spec = load_yaml(command.CONFIG)["eval"]["board"]
    owner = load_yaml(CONFIGS / load_yaml(spk.CONFIG)["source"]["survey"])["owner"]["spk"]
    if len(owner.encode()) >= SPEAKER_ID_BYTES:
        raise ValueError(f"speaker id {owner!r} does not fit svc_listen's {SPEAKER_ID_BYTES} bytes")
    listed = json.loads(command.COMMANDS.read_text(encoding="utf-8"))["commands"]
    named = b"".join(c["id"].encode() + b"\0" + c["text"].encode() + b"\0" for c in listed)
    named += b"\0" * (-(LISTEN_HEAD.size + len(named)) % 4)
    tail = pitch_lag_hops(models)
    sessions = [
        (row, np.pad(clean, (0, tail * grid.HOP_SAMPLES)), np.pad(vad, (0, tail)))
        for row, clean, vad, _f, _p in gate.heard_sessions(trained.cfg, spec, data_paths())
    ]
    laid = [listen_session(clean, vad, decided_of, pitch_of, mel) for _, clean, vad in sessions]
    checks = [[(0, 0, NO_CHECK, 0)] * len(layout[1]) for layout in laid]
    bodies = [
        session_body(clean, vad, layout, checked, False)
        for (_, clean, vad), layout, checked in zip(sessions, laid, checks, strict=True)
    ]
    rooms = [
        pack_models.partition_bytes(p, pack_models.UNIT_PARTITIONS) - LISTEN_HEAD.size - len(named)
        for p in LISTEN_PARTITIONS
    ]
    rounds = round_layout([len(b) for b in bodies], rooms)
    if speaker_on:
        enrol_at = enrolment_session(sessions, laid, rounds)
        checks = speaker_checks(sessions, laid, enrol_at)
        bodies = [
            session_body(clean, vad, layout, checked, k == enrol_at)
            for k, ((_, clean, vad), layout, checked) in enumerate(zip(sessions, laid, checks, strict=True))
        ]
    out.mkdir(parents=True, exist_ok=True)
    for stale in out.glob("listen_*.bin"):
        stale.unlink()
    written = []
    for k, parts in enumerate(rounds):
        flags = (SPEAKER_ON | (SPEAKER_AFRESH if k == 0 else 0)) if speaker_on else 0
        for label, held in zip(LISTEN_PARTITIONS, parts, strict=True):
            head = LISTEN_HEAD.pack(LISTEN_MAGIC, len(held), len(listed), reject, margin, flags, owner.encode())
            path = out / f"listen_{k}_{label}.bin"
            path.write_bytes(head + named + b"".join(bodies[i] for i in held))
            written.append(path)
    return written


def gate_on_chip(log: Path, labels: Path) -> dict:
    """Gate 3 counted on the chip's own decisions, as the unit app prints one for each window of the gate rounds."""
    meta = json.loads(labels.read_text(encoding="utf-8"))
    decided = {
        int(w): int(c) for w, c in re.findall(r"gate window (\d+): board (-?\d+)", log.read_text(errors="replace"))
    }
    if sorted(decided) != list(range(len(meta["windows"]))):
        raise ValueError(f"{log}: {len(decided)} gate windows, the record holds {len(meta['windows'])}")
    names = meta["names"]
    commands = [(w["expected"], decided[k]) for k, w in enumerate(meta["windows"]) if w["expected"] != gate.REJECT]
    others = [decided[k] for k, w in enumerate(meta["windows"]) if w["expected"] == gate.REJECT]
    right = sum(c != ctc_score.REJECTED and names[c] == e for e, c in commands)
    accepted = sum(c != ctc_score.REJECTED for c in others)
    return {"accepted_right": f"{right}/{len(commands)}", "false_accepts": f"{accepted}/{len(others)}"}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", type=Path, default=PROBE_DIR)
    parser.add_argument("--work", type=Path, default=ML_ROOT / "artifacts" / "command_ctc" / "probe")
    parser.add_argument("--run", type=Path, help="stream a row of this trained run's ladder instead of random weights")
    parser.add_argument("--row", help="the row of <run>/int8/ladder.yaml whose graph streams")
    heard = parser.add_mutually_exclusive_group()
    heard.add_argument("--contract-pitch", metavar="BUILD", help="the row of the run's ladder on the contract's pitch")
    heard.add_argument("--kaldi-pitch", action="store_true", help="the row of the run's ladder on Kaldi's pitch")
    parser.add_argument("--hold", choices=sorted(gate.HOLDS), help="the row of the ladder with these pitch dims folded")
    parser.add_argument("--gate-log", type=Path, help="count Gate 3 on the chip's decisions in this unit app log")
    parser.add_argument("--listen", action="store_true", help="write svc_listen's rounds of Gate 3 sessions instead")
    parser.add_argument("--speaker", action="store_true", help="with --listen, the rounds with the speaker check on")
    parser.add_argument(
        "--set", dest="overrides", action="append", default=[], metavar="KEY=VALUE", help="a random net's"
    )
    parser.add_argument("--net-only", action="store_true", help="only the streamed nets, as make ai-unit-ctc runs them")
    parser.add_argument("--in-flash", action="store_true", help="the net's graph left in flash, its tensors in PSRAM")
    args = parser.parse_args(argv)
    if args.gate_log:
        print(gate_on_chip(args.gate_log, args.out / GATE_LABELS))
        return 0
    if args.listen:
        for path in listen_rounds(load_yaml(ctc.CONFIG), LISTEN_DIR, args.speaker):
            print(f"{path}: {path.stat().st_size} bytes")
        return 0
    if (args.run is None) != (args.row is None):
        parser.error("--run and --row go together")
    if args.run and args.overrides:
        parser.error("--set shapes the random net, a run keeps its own config")
    hearing, cfg = quant.Hearing(args.kaldi_pitch, args.hold, args.contract_pitch), ctc.configured(args.overrides)
    for path in probe(cfg, args.out, args.work, args.run, args.row, hearing, args.net_only, args.in_flash):
        print(f"{path}: {path.stat().st_size} bytes")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
