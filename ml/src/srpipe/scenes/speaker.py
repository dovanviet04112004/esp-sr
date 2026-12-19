"""The speaker verification survey of KEHOACH 3.17 on the PC: extractors of ml/spk_ref embed the owner's Gate 3 command
windows through board B, the command split's test speakers through the board simulation near 1 m and 3 m with no
noise source, and whole VIVOS test utterances with no board. The owner's model is the mean of k enrolment windows.
Figures: EER, and the owner's windows kept where at most rule.impostors_passing of the impostors' pass, in all and
on those the locked command run accepts as the command said. Run: python -m srpipe.scenes.speaker [--workers N];
--onnx writes the speaker service's extractor as ONNX instead (KEHOACH 10.18)."""

from __future__ import annotations

import argparse
import csv
import json
import math
import multiprocessing
from collections import defaultdict
from dataclasses import dataclass, replace
from itertools import pairwise
from pathlib import Path

import numpy as np
import soundfile as sf
import yaml
from scipy import signal

from srpipe.core import corpus, screen, splits
from srpipe.core.audio_io import ItemReader, ramped, to_float, to_int16
from srpipe.core.config import CONFIGS, ML_ROOT, data_paths, device_of, load_yaml, on_contract_pitch
from srpipe.dsp.afe.chain import PCM_MAX, PCM_MIN, ChainConfig
from srpipe.dsp.spec import spk_fbank
from srpipe.dsp.spec.mel import Mel, MelConfig
from srpipe.export import pack_models
from srpipe.generated import afe, array, grid, speaker
from srpipe.scenes import device, refs
from srpipe.tasks import command
from srpipe.tasks.command import eval as gate

CONFIG = CONFIGS / "scenes" / "speaker.yaml"
TTS_CONFIG = CONFIGS / "common" / "tts.yaml"
HOP = grid.HOP_SAMPLES
SESSION_STREAM = 1  # the impostors' sessions: speakers' utterances and rooms
ENROL_STREAM = 2  # the owner's enrolment sets
NOISE_STREAM = 4  # each owner session's room, noise file and start
WAKE_STREAM = 5  # the wake word ahead of each owner window
CLOSE_STREAM = 6  # a close talker's quiet and utterances
PHRASE_STREAM = 7  # a stranger's phrases, and the one ahead
SESSIONS = 2  # of every close stranger, as many as their rooms
RAMP_S = 0.01  # a close clip's edges
WAKE_WORDS = "wake words"  # the owner's, heard in a session of their own
LANGUAGE = "vivos"
PCM_FULL_SCALE = 32768.0
HANGOVER_HOPS = round(afe.VAD_HANGOVER_MS * grid.SAMPLE_RATE_HZ / 1000) // HOP
TRIM_HOPS = HANGOVER_HOPS - speaker.TAIL_HOPS
COMMAND_HOPS = -(-speaker.WINDOW_SAMPLES // HOP) - speaker.WAKE_HOPS  # of a window, at most
MARK_LATE_HOPS = 4  # a wake's mark past its word, median (ADR-0039)


@dataclass(frozen=True)
class Window:
    """One window of float samples at the grid's rate, its speaker, the group it is reported in, and for the owner's
    whether the command run accepts it as the command said and the utterances, <session>#<k>, it covers; lead_hops of
    its hops come ahead of its utterance's first vad hop; ahead is the clean audio up to the end of the wake word said
    before it, None on a board with no wake; energies are its noise sums, kept once its audio is let go."""

    spk: str
    group: str
    samples: np.ndarray
    accepted: bool = False
    said: tuple[str, ...] = ()
    lead_hops: int = 0
    ahead: np.ndarray | None = None
    energies: tuple[int, int, int, int] | None = None


def board_cfg(cfg: dict) -> dict:
    """The model-config shape device_of reads: the survey's board simulation with the contract's front end."""
    return {"features": cfg["features"]}


def window_of(clean: np.ndarray, start: int, end: int) -> np.ndarray:
    """The clean int16 samples of hops start..end as float32."""
    return to_float(clean[start * HOP : (end + 1) * HOP]).astype(np.float32)


def owner_windows(cfg: dict, paths: dict, pcm_of: NoisyPcm | None = None, vads: dict | None = None) -> list[Window]:
    """Every command window Gate 3 scores of the owner's sessions, grouped by session date and distance: a session
    saying a listed command, a window over an utterance the chain finds in the session alone, not left out; each
    decided by owner.command's run as board B decides it, its pitch dims held, at that NVS's thresholds. A session
    pcm_of gives is heard as those samples; vads, when given, takes each owner session's vad per hop."""
    spec = load_yaml(command.CONFIG)["eval"]["board"]
    decide = cfg["owner"]["command"]
    net = gate.load_ctc(ML_ROOT / decide["run"])
    heard = gate.holding(gate.ctc_heard, gate.HOLDS[decide["hold"]])
    run_cfg = on_contract_pitch(net.cfg)
    listed = json.loads(command.COMMANDS.read_text(encoding="utf-8"))["commands"]
    command_of = {tuple(corpus.sounds(c["text"])): c["id"] for c in listed}
    dev = device_of(run_cfg)
    chain_cfg = ChainConfig(balance_gains=device.load_microphones(dev["microphone"]).gains)
    mel = Mel(MelConfig(**dev["features"]))
    left = {(s, int(k)) for s, _, k in (n.partition("#") for n in spec.get("left_out_utterances", []))}
    manifest = list(csv.DictReader((paths["manifests"] / spec["manifest"]).open(encoding="utf-8")))
    counted = [r for r in manifest if gate.counted(r, spec)]
    out = []
    for r, clean, vad, features, pitch in gate.heard_rows(run_cfg, counted, paths, manifest, pcm_of):
        expected = gate.expected_of(r["kind"], r["prompt"], command_of)
        if r["spk"] != cfg["owner"]["spk"] or expected == gate.REJECT:
            continue
        if vads is not None:
            vads[r["session"]] = vad
        spans = device.utterances(vad)
        owned = gate.owners(spans, gate.said_alone(r, paths, chain_cfg, mel))
        group = f"{r['session'][:8]} {r['distance_cm']}"
        cut = device.command_cut(spans)
        cuts = zip(cut, spans, owned, gate.ctc_windows(features, pitch, spans), strict=True)
        for (start, end), (first, _), said, x in cuts:
            if said and not any((r["session"], k) in left for k in said):
                h = heard(net, x)
                acted = h.command == expected and h.accepted(decide["reject_permille"], decide["margin_permille"])
                keys = tuple(f"{r['session']}#{k}" for k in said)
                out.append(Window(r["spk"], group, window_of(clean, start, end), acted, keys, max(0, first - start)))
    return out


def voice_of(w: Window, n_samples: int) -> np.ndarray:
    """The int16 samples svc_listen's speaker check hears of w (KEHOACH 3.17, ADR-0059): the last n_samples of the
    audio up to its wake word's end, then of its command from PAUSE_HOPS ahead of its first vad hop to TAIL_HOPS past
    its speech, its first COMMAND_HOPS alone when longer; without a wake word, of its whole lead and command."""
    heard = w.samples[: max(0, len(w.samples) - TRIM_HOPS * HOP)]
    if w.ahead is not None:
        command = heard[max(0, w.lead_hops - speaker.PAUSE_HOPS) * HOP :]
        heard = np.concatenate([w.ahead, command[: COMMAND_HOPS * HOP]])
    return spk_fbank.tail(np.rint(heard * PCM_FULL_SCALE).astype(np.int16), n_samples)


def word_ahead(clean: np.ndarray, first: int, last: int) -> np.ndarray:
    """The clean int16 samples a speaker window takes ahead of a command, as float32: its length up to where the mark
    of a wake word of vad hops first to last settles, background ahead of a short word and all (ADR-0039)."""
    mark = max(first + 1, last + 1 - HANGOVER_HOPS + MARK_LATE_HOPS) * HOP
    return to_float(clean[max(0, mark - speaker.WINDOW_SAMPLES) : mark]).astype(np.float32)


def owner_wakes(cfg: dict, paths: dict, pcm_of: NoisyPcm | None = None, vads: dict | None = None) -> dict:
    """By distance in cm, word_ahead of every wake word the owner says in the board manifest's wake sessions of the
    product's shift whose prompt starts with the locked word; pcm_of and vads as owner_windows takes them."""
    spec = load_yaml(command.CONFIG)["eval"]["board"]
    word = json.loads(pack_models.LOCK.read_text(encoding="utf-8"))["models"]["wake"]["word"]
    dev = device_of(board_cfg(cfg))
    chain_cfg = ChainConfig(balance_gains=device.load_microphones(dev["microphone"]).gains)
    mel = Mel(MelConfig(**dev["features"]))
    out: dict[str, list[np.ndarray]] = defaultdict(list)
    for r in csv.DictReader((paths["manifests"] / spec["manifest"]).open(encoding="utf-8")):
        said = r["kind"] == "wake" and r["spk"] == cfg["owner"]["spk"] and r["prompt"].startswith(word)
        if not said or r["pcm_shift"] != str(spec["pcm_shift"]):
            continue
        noisy = pcm_of.get(r["session"]) if pcm_of is not None else None
        pcm = device.session_mics(paths["raw"] / "device" / r["board"] / r["session"]) if noisy is None else noisy
        clean, figures, _ = device.listen(pcm, chain_cfg, mel)
        vad = figures[:, 0].astype(bool)
        if vads is not None:
            # NoisyPcm drops the chain's lag from the front, so a session's vad runs that far past its samples.
            vads[r["session"]] = np.pad(vad, (0, device.CHAIN_LAG_HOPS))
        out[r["distance_cm"]] += [word_ahead(clean, *span) for span in device.utterances(vad)]
    return dict(out)


def after_wake(windows: list[Window], wakes: dict, seed: int) -> list[Window]:
    """The owner's windows each said after one of their own wake words, drawn by seed from wakes[the window's group]."""
    rng = np.random.default_rng([seed, WAKE_STREAM])
    return [replace(w, ahead=wakes[w.group][int(rng.integers(len(wakes[w.group])))]) for w in windows]


def speech_of(w: Window) -> Window:
    """w from its utterance's first vad hop: what b0 hears when the window's lead is cut away."""
    return replace(w, samples=w.samples[w.lead_hops * HOP :], lead_hops=0)


def snr_db(w: Window) -> float:
    """What the board can tell of a window's noise: the power of its utterance over that of its lead, the clean
    samples ahead of the first vad hop, in dB; NaN without a lead or with a silent one."""
    lead, speech = w.samples[: w.lead_hops * HOP], w.samples[w.lead_hops * HOP :]
    floor = float(np.mean(np.square(lead, dtype=np.float64))) if len(lead) else 0.0
    if not floor > 0 or not len(speech):
        return math.nan
    return 10.0 * math.log10(float(np.mean(np.square(speech, dtype=np.float64))) / floor)


def with_noise(
    pcm: np.ndarray, speech: np.ndarray, rirs: np.ndarray, noise: np.ndarray, snr_db: float, mics: device.Microphones
) -> np.ndarray:
    """A recording (samples, mics) int16 with noise from the room's noise source, through the pair's response, at
    snr_db: the talker's power at ch0 over the speech hops, the floor's power over the others taken out, over the
    noise's whole at ch0; floored and saturated as drv_audio's shift does (KEHOACH 1.2). A one-microphone
    recording (ADR-0042) takes the noise as ch0 hears it."""
    x = pcm.astype(np.float64)
    n = len(x)
    air = np.stack([signal.fftconvolve(noise[:n], rirs[device.NOISE, m])[:n] for m in range(array.N_MICS)])
    heard = device.respond(air, mics)[: x.shape[1]]
    power = np.mean(x[: n // HOP * HOP, 0].reshape(-1, HOP) ** 2, axis=1)
    speech = speech[: len(power)]
    if not speech.any() or speech.all():
        raise ValueError("a recording needs hops with speech and hops without to set the noise's level")
    talker = float(power[speech].mean() - power[~speech].mean())
    if not talker > 0:
        raise ValueError("the speech hops are no louder than the others")
    heard *= math.sqrt(talker / 10.0 ** (snr_db / 10.0) / float(np.mean(heard[0] ** 2)))
    return np.clip(np.floor(x + heard.T), PCM_MIN, PCM_MAX).astype(np.int16)


class NoisyPcm:
    """The owner's sessions with noise, made as gate.heard_rows asks for them: each session of vads draws a room of
    the board simulation's bank, a pool of pools by weight when there is more than one, a file of it and its start,
    from seed and its place in vads, alike at every SNR; a session vads lacks is heard as recorded."""

    def __init__(self, cfg: dict, vads: dict, snr_db: float, pools: list[dict], paths: dict, seed: int) -> None:
        self.dev = device_of(board_cfg(cfg))
        self.vads, self.snr_db, self.seed = vads, snr_db, seed
        self.order = {session: k for k, session in enumerate(sorted(vads))}
        spec = load_yaml(command.CONFIG)["eval"]["board"]
        manifest = csv.DictReader((paths["manifests"] / spec["manifest"]).open(encoding="utf-8"))
        self.folders = {r["session"]: paths["raw"] / "device" / r["board"] / r["session"] for r in manifest}
        self.bank = device.room_bank(self.dev, paths["interim"], 1)
        self.mics = device.load_microphones(self.dev["microphone"])
        noisy_dev = self.dev | {"noise": self.dev["noise"] | {"pools": pools}}
        self.files = device.noise_files(noisy_dev, paths["raw"], set(screen.rejected(paths["interim"])))
        weights = np.array([pool["weight"] for pool in pools], dtype=np.float64)
        self.weights = weights / weights.sum()
        self.raw = ItemReader(paths["raw"])

    def get(self, session: str) -> np.ndarray | None:
        if session not in self.vads:
            return None
        rng = np.random.default_rng([self.seed, NOISE_STREAM, self.order[session]])
        rirs = np.load(self.bank / f"room_{int(rng.integers(self.dev['rooms']['count'])):04d}.npy")
        files = self.files[0 if len(self.files) == 1 else int(rng.choice(len(self.files), p=self.weights))]
        y = self.raw.read(files[int(rng.integers(len(files)))])
        pcm = device.session_mics(self.folders[session])
        start = int(rng.integers(max(1, len(y) - len(pcm))))
        speech = self.vads[session][device.CHAIN_LAG_HOPS :].astype(bool)
        return with_noise(pcm, speech, rirs, np.resize(y[start:], len(pcm)), self.snr_db, self.mics)


def phrases_of(x: np.ndarray, spec: dict) -> list[tuple[int, int]]:
    """Spans in samples of an utterance x as long as a wake word or a command, between spec's min_s and max_s, one after
    another, each ended at the quietest 10 ms the bounds leave it."""
    least, most, step = (round(s * grid.SAMPLE_RATE_HZ) for s in (spec["min_s"], spec["max_s"], 0.01))
    out, at = [], 0
    while at + most <= len(x):
        tail = x[at + least : at + most]
        power = np.mean(np.square(tail[: len(tail) // step * step].reshape(-1, step)), axis=1)
        end = at + least + int(np.argmin(power)) * step
        out.append((at, end))
        at = end
    return out


def phrase_rows(rows: list[splits.Row], reader: ItemReader, spec: dict, rng: np.random.Generator) -> list[splits.Row]:
    """per_session phrases of a speaker's utterances rows as rows of their own, spans of the items the loudest half of
    which is no quieter than the utterance's by under_db, drawn by rng and left in their order."""
    out = []
    for row in rows:
        x = reader.read(row.item)
        base, _, span = row.item.partition("@")
        start = float(span.split("-")[0]) if span else 0.0
        floor = device.active_rms(x, spec["active_below_peak_db"]) * 10.0 ** (-spec["under_db"] / 20.0)
        out += [
            replace(row, item=f"{base}@{start + a / grid.SAMPLE_RATE_HZ:.4f}-{start + b / grid.SAMPLE_RATE_HZ:.4f}")
            for a, b in phrases_of(x, spec)
            if np.any(x[a:b]) and device.active_rms(x[a:b], spec["active_below_peak_db"]) >= floor
        ]
    picked = rng.choice(len(out), min(spec["per_session"], len(out)), replace=False)
    return [out[i] for i in sorted(picked)]


def after_another(windows: list[Window], spans: list[tuple[int, int]], clean: np.ndarray, rng) -> list[Window]:
    """Windows of one talker's session, over the vad spans, each said after another utterance of the session standing
    for the wake word; a session of one window gives none."""
    if len(windows) < 2:
        return []
    others = (np.arange(len(windows)) + rng.integers(1, len(windows), len(windows))) % len(windows)
    return [replace(w, ahead=word_ahead(clean, *spans[k])) for w, k in zip(windows, others.tolist(), strict=True)]


def _impostor_session(job: tuple) -> list[Window]:
    dev, k, rows, bank, room, group, roots, pools, phrase = job
    mics = device.load_microphones(dev["microphone"])
    readers = {name: ItemReader(root) for name, root in roots.items()}
    rng = np.random.default_rng([dev["seed"], PHRASE_STREAM, k])
    if phrase is not None:
        rows = phrase_rows(rows, readers["raw"], phrase, rng)
    captured, spans, draws, _ = device.simulate_session(dev, k, rows, bank, mics, pools, readers, room=room)
    chain_cfg = ChainConfig(balance_gains=mics.gains, agc_start_db=draws.get("agc_start_db"))
    clean, figures, _ = device.listen(captured, chain_cfg, Mel(MelConfig(**dev["features"])))
    said = [(s // HOP + device.CHAIN_LAG_HOPS, -(-e // HOP) + device.CHAIN_LAG_HOPS) for s, e in spans]
    utterances = device.utterances(figures[:, 0].astype(bool))
    held = [
        (Window(rows[0].spk, group, window_of(clean, start, end), lead_hops=max(0, first - start)), (first, last))
        for (start, end), (first, last) in zip(device.command_cut(utterances), utterances, strict=True)
        if any(first < stop and begin <= last for begin, stop in said)
    ]
    windows = [w for w, _ in held]
    return windows if phrase is None else after_another(windows, [span for _, span in held], clean, rng)


def impostor_jobs(
    cfg: dict, paths: dict, noise: tuple[list[dict], float] | None = None, phrases: bool = False
) -> list[tuple]:
    """One session of per_speaker utterances in a room of each distance group for every test speaker with enough
    utterances, drawn from the survey's seed; the simulation's own noise source off, or with noise, (pools, SNR in
    dB), a file of those pools by their weights from it at that SNR, every other draw alike. With phrases, the session
    says phrases of those utterances (impostors.phrase), each window after another of them (after_another)."""
    spec = cfg["impostors"]
    dev = device_of(board_cfg(cfg))
    bank = device.room_bank(dev, paths["interim"], 1)
    labels = yaml.safe_load((bank / "rooms.yaml").read_text(encoding="utf-8"))["labels"]
    distance = np.array([label["talker"]["distance_m"] for label in labels])
    rooms = {name: np.flatnonzero((distance >= lo) & (distance <= hi)) for name, (lo, hi) in spec["rooms_m"].items()}
    by = defaultdict(list)
    for row in splits.read_split(paths["splits"] / spec["split"]):
        by[row.spk].append(row)
    speakers = sorted(s for s, rows in by.items() if len(rows) >= spec["min_utterances"])
    if noise is None:
        sim = dev | {"seed": cfg["seed"], "noise": dev["noise"] | {"probability": 0.0}}
        pools = []
    else:
        drawn = {"probability": 1.0, "snr_db": [noise[1], noise[1]], "pools": noise[0]}
        sim = dev | {"seed": cfg["seed"], "noise": dev["noise"] | drawn}
        pools = device.noise_files(sim, paths["raw"], set(screen.rejected(paths["interim"])))
    roots = {"raw": paths["raw"], "interim": paths["interim"]}
    rng = np.random.default_rng([cfg["seed"], SESSION_STREAM])
    jobs = []
    for spk in speakers:
        for group, pool in rooms.items():
            picked = rng.choice(len(by[spk]), min(spec["per_speaker"], len(by[spk])), replace=False)
            rows = [by[spk][int(i)] for i in sorted(picked)]
            phrase = spec["phrase"] if phrases else None
            jobs.append((sim, len(jobs), rows, bank, int(rng.choice(pool)), group, roots, pools, phrase))
    return jobs


def impostor_windows(
    cfg: dict, paths: dict, workers: int, noise: tuple[list[dict], float] | None = None, phrases: bool = False
) -> list[Window]:
    """The windows of every session of impostor_jobs, simulated by workers processes."""
    with multiprocessing.get_context("spawn").Pool(workers) as pool:
        return [w for part in pool.map(_impostor_session, impostor_jobs(cfg, paths, noise, phrases)) for w in part]


def close_pcm(clips: list[np.ndarray], spec: dict, noise: tuple[np.ndarray, float] | None, rng) -> np.ndarray:
    """(samples, 1) int16: clips said one after another close to a headset's microphone in no room, each at level_dbfs
    over its loud hops with lead_s of quiet ahead of the first and gap_s after each, the quiet white at floor_dbfs;
    noise, (samples, SNR in dB), under the whole at that SNR to the clips' level."""
    quiet = [np.zeros(round(s * grid.SAMPLE_RATE_HZ)) for s in (spec["lead_s"], spec["gap_s"])]
    level = 10.0 ** (spec["level_dbfs"] / 20.0)
    said = [ramped(x * level / device.active_rms(x, spec["active_below_peak_db"]), RAMP_S) for x in clips]
    pcm = np.concatenate([quiet[0], *(part for x in said for part in (x, quiet[1]))])
    pcm += rng.normal(0.0, 10.0 ** (spec["floor_dbfs"] / 20.0), len(pcm))
    if noise is not None:
        y, snr_db = np.resize(noise[0], len(pcm)), noise[1]
        pcm += y * level * 10.0 ** (-snr_db / 20.0) / max(math.sqrt(float(np.mean(y**2))), 1e-9)
    return to_int16(pcm[: len(pcm) // HOP * HOP])[:, None]


def _close_session(job: tuple) -> list[Window]:
    """The windows of one talker's clips through the chain of one microphone, a stranger's each after another."""
    dev, k, rows, spk, group, raw, spec, phrase, noise = job
    reader, rng = ItemReader(raw), np.random.default_rng([dev["seed"], CLOSE_STREAM, k])
    if phrase is not None:
        rows = phrase_rows(rows, reader, phrase, rng)
    under = (reader.read(noise[0][int(rng.integers(len(noise[0])))]), noise[1]) if noise is not None else None
    pcm = close_pcm([reader.read(row.item) for row in rows], spec, under, rng)
    chain_cfg = ChainConfig(balance_gains=device.load_microphones(dev["microphone"]).gains)
    clean, figures, _ = device.listen(pcm, chain_cfg, Mel(MelConfig(**dev["features"])))
    spans = device.utterances(figures[:, 0].astype(bool))
    windows = [
        Window(spk, group, window_of(clean, start, end), True, lead_hops=max(0, first - start))
        for (start, end), (first, _) in zip(device.command_cut(spans), spans, strict=True)
    ]
    if phrase is not None:
        return after_another(windows, spans, clean, rng)
    return [replace(w, ahead=word_ahead(clean, *span)) for w, span in zip(windows, spans, strict=True)]


def close_cfg(cfg: dict) -> dict:
    """The survey's config for close_windows's windows: the owner enrols from close.enrol's."""
    return cfg | {"owner": cfg["owner"] | {"enrol": cfg["close"]["enrol"]}}


def close_windows(cfg: dict, paths: dict, workers: int, noise: tuple[list[dict], float] | None = None) -> list[Window]:
    """The survey's people close to a headset's one microphone (KEHOACH 3.17): the owner's takes, a session a recording,
    each after one of their own wake words, the enrolment recordings' words never the others'; and SESSIONS sessions of
    phrases of every test speaker."""
    spec, strangers = cfg["close"], cfg["impostors"]
    dev = device_of(board_cfg(cfg)) | {"seed": cfg["seed"]}
    under = None
    if noise is not None:
        listed = device.noise_files(
            dev | {"noise": dev["noise"] | {"pools": noise[0]}}, paths["raw"], set(screen.rejected(paths["interim"]))
        )
        under = ([name for files in listed for name in files], noise[1])
    enrol = f"{spec['enrol']['date']} {spec['enrol']['distance_cm']}"
    owner, takes, jobs = cfg["owner"]["spk"], defaultdict(list), []
    for folder in (spec["takes"], spec["wakes"]):
        for name in sorted(p.name for p in (paths["raw"] / folder).glob("*.wav")):
            recording = WAKE_WORDS if folder == spec["wakes"] else name.rsplit("_", 1)[0]
            takes[recording].append(splits.Row(f"{folder}/{name}", owner, splits.ABSENT, "public"))

    def ask(rows: list[splits.Row], spk: str, group: str, phrase: dict | None) -> None:
        jobs.append((dev, len(jobs), rows, spk, group, paths["raw"], spec, phrase, under))

    ask(takes.pop(WAKE_WORDS), WAKE_WORDS, WAKE_WORDS, None)
    for name, rows in takes.items():
        ask(rows, owner, spec["tested"] if name.endswith(spec["test_recording"]) else enrol, None)
    by = defaultdict(list)
    for row in splits.read_split(paths["splits"] / strangers["split"]):
        by[row.spk].append(row)
    rng = np.random.default_rng([cfg["seed"], CLOSE_STREAM])
    for spk in sorted(s for s, rows in by.items() if len(rows) >= strangers["min_utterances"]):
        for _ in range(SESSIONS):
            picked = rng.choice(len(by[spk]), min(strangers["per_speaker"], len(by[spk])), replace=False)
            ask([by[spk][int(i)] for i in sorted(picked)], spk, "close", strangers["phrase"])
    with multiprocessing.get_context("spawn").Pool(workers) as pool:
        found = [w for part in pool.map(_close_session, jobs) for w in part]
    heard = [w.ahead for w in found if w.spk == WAKE_WORDS]
    half = len(heard) // 2
    of = {enrol: heard[:half], spec["tested"]: heard[half:]}
    mine = after_wake([w for w in found if w.spk == owner], of, cfg["seed"])
    return mine + [w for w in found if w.spk not in (owner, WAKE_WORDS)]


def language_windows(cfg: dict, paths: dict) -> list[Window]:
    """Every utterance of the baseline corpus, whole, its speaker from its folder."""
    out = []
    for folder in sorted(p for p in (paths["raw"] / cfg["language"]["corpus"]).iterdir() if p.is_dir()):
        for wav in sorted(folder.glob("*.wav")):
            x, rate = sf.read(wav, dtype="float32")
            if rate != grid.SAMPLE_RATE_HZ:
                raise ValueError(f"{wav}: {rate} Hz, the grid is {grid.SAMPLE_RATE_HZ}")
            out.append(Window(folder.name, LANGUAGE, x))
    return out


def unit(x: np.ndarray) -> np.ndarray:
    return x / np.linalg.norm(x, axis=-1, keepdims=True)


def eer(target: np.ndarray, nontarget: np.ndarray) -> float:
    """The equal error rate of scores accepted at or above a threshold: where the share of targets under it meets the
    share of non-targets at or above it, averaged there."""
    thresholds = np.unique(np.concatenate([target, nontarget]))
    miss = np.searchsorted(np.sort(target), thresholds, side="left") / len(target)
    false = 1.0 - np.searchsorted(np.sort(nontarget), thresholds, side="left") / len(nontarget)
    k = int(np.argmin(np.abs(miss - false)))
    return float((miss[k] + false[k]) / 2.0)


def threshold_at(nontarget: np.ndarray, passing: float) -> float:
    """The lowest threshold, accepting scores above it, that lets at most passing of the non-targets through."""
    ranked = np.sort(nontarget)[::-1]
    allowed = math.floor(passing * len(ranked))
    return float(ranked[allowed]) if allowed < len(ranked) else -math.inf


def pair_eer(embeddings: np.ndarray, speakers: list[str]) -> float:
    """EER over every pair of windows: same speaker against different speakers."""
    e = unit(embeddings)
    scores = e @ e.T
    same = np.equal.outer(np.array(speakers), np.array(speakers))
    upper = np.triu(np.ones_like(same), k=1)
    return eer(scores[same & upper], scores[~same & upper])


def owner_figures(
    embeddings: np.ndarray, windows: list[Window], cfg: dict, edges_s: list[float]
) -> dict[int, dict[str, float]]:
    """Per enrolment count, the median over the draws of: EER of the owner's other windows against the impostors',
    the share of them kept at the rule's threshold in all, per group and per window length, the accepted ones kept per
    group and per distance with its groups pooled (KEHOACH 3.17's gate), the impostors passing in each group, and the
    accepted windows kept at each share of rule.curve."""
    owner = cfg["owner"]
    enrol_group = f"{owner['enrol']['date']} {owner['enrol']['distance_cm']}"
    mine = [i for i, w in enumerate(windows) if w.spk == owner["spk"]]
    pool = [i for i in mine if windows[i].group == enrol_group]
    others = [i for i, w in enumerate(windows) if w.spk != owner["spk"]]
    e = unit(embeddings)
    passing = cfg["rule"]["impostors_passing"]
    out = {}
    for count in owner["counts"]:
        rng = np.random.default_rng([cfg["seed"], ENROL_STREAM, count])
        rows = defaultdict(list)
        for _ in range(owner["draws"]):
            enrolled = set(rng.choice(pool, count, replace=False).tolist())
            model = unit(e[sorted(enrolled)].mean(axis=0))
            tested = [i for i in mine if i not in enrolled]
            target, nontarget = e[tested] @ model, e[others] @ model
            threshold = threshold_at(nontarget, passing)
            rows["eer"].append(eer(target, nontarget))
            rows["kept"].append(float(np.mean(target > threshold)))
            for group in sorted({windows[i].group for i in tested}):
                held = [k for k, i in enumerate(tested) if windows[i].group == group]
                rows[f"kept {group}"].append(float(np.mean(target[held] > threshold)))
                acted = [k for k in held if windows[tested[k]].accepted]
                rows[f"kept accepted {group}"].append(float(np.mean(target[acted] > threshold)))
            for distance in sorted({windows[i].group.split()[-1] for i in tested}):
                held = [k for k, i in enumerate(tested) if windows[i].group.split()[-1] == distance]
                acted = [k for k in held if windows[tested[k]].accepted]
                rows[f"kept accepted {distance} cm"].append(float(np.mean(target[acted] > threshold)))
            acted = [k for k, i in enumerate(tested) if windows[i].accepted]
            rows["kept accepted"].append(float(np.mean(target[acted] > threshold)))
            for share in cfg["rule"]["curve"]:
                rows[f"kept accepted at {share}"].append(float(np.mean(target[acted] > threshold_at(nontarget, share))))
            seconds = np.array([len(windows[i].samples) / grid.SAMPLE_RATE_HZ for i in tested])
            bins = np.digitize(seconds, edges_s)
            for b in range(len(edges_s) + 1):
                if np.any(bins == b):
                    rows[f"kept length {b}"].append(float(np.mean(target[bins == b] > threshold)))
            for group in sorted({windows[i].group for i in others}):
                held = [k for k, i in enumerate(others) if windows[i].group == group]
                rows[f"passing {group}"].append(float(np.mean(nontarget[held] > threshold)))
        out[count] = {key: float(np.median(v)) for key, v in rows.items()} | {"kept min": float(np.min(rows["kept"]))}
    return out


def length_names(edges_s: list[float]) -> list[str]:
    bounds = [0.0, *edges_s, math.inf]
    return [
        f"< {hi:g} s" if lo == 0 else (f">= {lo:g} s" if hi == math.inf else f"{lo:g}-{hi:g} s")
        for lo, hi in pairwise(bounds)
    ]


def report(results: dict, windows: list[Window], cfg: dict) -> str:
    """Markdown tables of the survey's figures, percentages."""
    owner, groups = cfg["owner"], sorted({w.group for w in windows if w.spk == cfg["owner"]["spk"]})
    impostor_groups = sorted({w.group for w in windows if w.spk != owner["spk"]})
    counts = defaultdict(int)
    for w in windows:
        counts[(w.spk == owner["spk"], w.group)] += 1
    speakers = len({w.spk for w in windows if w.spk != owner["spk"]})
    accepted = {g: sum(w.accepted for w in windows if w.spk == owner["spk"] and w.group == g) for g in groups}
    lines = [
        "owner windows (accepted by the command run): "
        f"{', '.join(f'{g} cm {counts[(True, g)]} ({accepted[g]})' for g in groups)}; "
        f"impostor windows of {speakers} "
        f"speakers: {', '.join(f'{g} {counts[(False, g)]}' for g in impostor_groups)}",
        "",
        "| extractor | VIVOS test, no board, EER | test speakers through the simulation, windows, EER |",
        "|---|---|---|",
    ]
    for name, r in results.items():
        lines.append(f"| {name} | {100 * r['language_eer']:.2f}% | {100 * r['impostor_eer']:.2f}% |")
    passing = 100 * cfg["rule"]["impostors_passing"]
    lines += [
        "",
        f"Owner against impostors, median of {owner['draws']} enrolments; kept at <= {passing:g}% of impostors "
        "passing:",
        "",
        f"| extractor | k | EER | kept (min) | {' | '.join(f'{g} cm' for g in groups)} | "
        f"{' | '.join(f'passing {g}' for g in impostor_groups)} |",
        "|---" * (4 + len(groups) + len(impostor_groups)) + "|",
    ]
    for name, r in results.items():
        for count, f in r["owner"].items():
            kept = " | ".join(f"{100 * f.get(f'kept {g}', math.nan):.1f}%" for g in groups)
            passed = " | ".join(f"{100 * f[f'passing {g}']:.1f}%" for g in impostor_groups)
            lines.append(
                f"| {name} | {count} | {100 * f['eer']:.2f}% | {100 * f['kept']:.1f}% ({100 * f['kept min']:.1f}%) "
                f"| {kept} | {passed} |"
            )
    lines += [
        "",
        f"Owner windows the command run accepts, kept at <= {passing:g}% of impostors passing, median:",
        "",
        f"| extractor | k | kept | {' | '.join(f'{g} cm' for g in groups)} |",
        "|---" * (3 + len(groups)) + "|",
    ]
    for name, r in results.items():
        for count, f in r["owner"].items():
            kept = " | ".join(f"{100 * f.get(f'kept accepted {g}', math.nan):.1f}%" for g in groups)
            lines.append(f"| {name} | {count} | {100 * f['kept accepted']:.1f}% | {kept} |")
    curve = cfg["rule"]["curve"]
    lines += [
        "",
        "Owner windows the command run accepts, kept at each share of impostors passing, median:",
        "",
        f"| extractor | k | {' | '.join(f'{100 * c:g}%' for c in curve)} |",
        "|---" * (2 + len(curve)) + "|",
    ]
    for name, r in results.items():
        for count, f in r["owner"].items():
            kept = " | ".join(f"{100 * f[f'kept accepted at {c}']:.1f}%" for c in curve)
            lines.append(f"| {name} | {count} | {kept} |")
    names = length_names(cfg["window_s"])
    lines += [
        "",
        "Owner kept by window length, largest k:",
        "",
        f"| extractor | {' | '.join(names)} |",
        "|---" * (1 + len(names)) + "|",
    ]
    for name, r in results.items():
        f = r["owner"][max(r["owner"])]
        lines.append(
            f"| {name} | "
            + " | ".join(f"{100 * f.get(f'kept length {b}', math.nan):.1f}%" for b in range(len(names)))
            + " |"
        )
    return "\n".join(lines)


def survey(cfg: dict, paths: dict, workers: int) -> tuple[dict, list[Window]]:
    """Every extractor's figures, and the owner's and impostors' windows they came from."""
    owner, impostors = owner_windows(cfg, paths), impostor_windows(cfg, paths, workers)
    language = language_windows(cfg, paths)
    board_windows = owner + impostors
    results = {}
    work = paths["cache"] / "spk_ref" / "work"
    for name, spec in cfg["extractors"].items():
        e = refs.embed(name, spec, [w.samples for w in board_windows + language], paths["cache"], work)
        board_e, language_e = e[: len(board_windows)], e[len(board_windows) :]
        results[name] = {
            "language_eer": pair_eer(language_e, [w.spk for w in language]),
            "impostor_eer": pair_eer(board_e[len(owner) :], [w.spk for w in impostors]),
            "owner": owner_figures(board_e, board_windows, cfg, cfg["window_s"]),
        }
    return results, board_windows


def onnx_probe(language: list[Window]) -> list[np.ndarray]:
    """Per speaker of the baseline corpus: one utterance, and all of theirs joined, cut at 12 s and at 30 s, the
    longest a note or a passage runs."""
    by_speaker: dict[str, list[np.ndarray]] = defaultdict(list)
    for w in language:
        by_speaker[w.spk].append(w.samples)
    out = []
    for clips in by_speaker.values():
        joined = np.concatenate(clips)
        out += [clips[0], joined[: 12 * grid.SAMPLE_RATE_HZ], joined[: 30 * grid.SAMPLE_RATE_HZ]]
    return out


def export_onnx(cfg: dict, paths: dict) -> Path:
    """The extractor tts.yaml's speaker_service names, as ONNX under cache/spk_ref/<name>/onnx/ by export.py of its uv
    project, which writes nothing unless every probe window's embedding matches torch to min_cosine."""
    pin = load_yaml(TTS_CONFIG)["speaker_service"]
    name = pin["extractor"]
    spec = cfg["extractors"][name]
    folder = refs.speaker_files(name, spec, paths["cache"])
    windows = onnx_probe(language_windows(cfg, paths))
    work = paths["cache"] / "spk_ref" / "work"
    work.mkdir(parents=True, exist_ok=True)
    listing, out = work / f"{name}_onnx_windows.npz", folder / "onnx"
    np.savez(listing, audio=np.concatenate(windows), bounds=np.cumsum([0, *(len(w) for w in windows)]))
    project = spec.get("project", name)
    args = [str(folder), str(listing), str(out), *spec.get("args", []), str(pin["min_cosine"])]
    refs.run(project, *args, projects=refs.SPEAKER_PROJECTS, script="export.py")
    return out


def service_speaker(tts: dict, cache: Path) -> tuple[Path, str, int]:
    """The speaker service's extractor of tts['speaker_service'] (KEHOACH 10.18): the folder make speaker-onnx wrote,
    the model name its embeddings carry (extractor and checkpoint sha256 prefix), and its threads.

    Raises:
        FileNotFoundError, ValueError: no export yet, or one of another checkpoint or under min_cosine.
    """
    pin = tts["speaker_service"]
    name = pin["extractor"]
    spec = load_yaml(CONFIG)["extractors"][name]
    checkpoint = spec["args"][0]
    folder = cache / "spk_ref" / name / "onnx"
    meta_path = folder / "meta.json"
    if not meta_path.exists():
        raise FileNotFoundError(f"no {meta_path}: make speaker-onnx")
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    if meta["checkpoint_sha256"] != spec["files"][checkpoint]["sha256"] or meta["min_cosine"] < pin["min_cosine"]:
        raise ValueError(f"{meta_path} is not of the pinned {checkpoint}, or under min_cosine: make speaker-onnx")
    return folder, f"{name}@{meta['checkpoint_sha256'][:8]}", int(pin["threads"])


# The server path (KEHOACH 10.18): a voiceprint of three passages this long, notes between NOTE_S and NOTE_MAX_S.
PASSAGE_S, PASSAGES, NOTE_S, NOTE_MAX_S = 15.0, 3, 10.0, 30.0


def joined(clips: list[np.ndarray], least_s: float, most_s: float) -> list[np.ndarray]:
    """Clips joined in order into pieces of at least least_s, each cut at most_s; a short rest is dropped."""
    pieces, held = [], []
    for clip in clips:
        held.append(clip)
        if sum(len(one) for one in held) >= least_s * grid.SAMPLE_RATE_HZ:
            pieces.append(np.concatenate(held)[: int(most_s * grid.SAMPLE_RATE_HZ)])
            held = []
    return pieces


def passages_and_notes(clips: list[np.ndarray]) -> tuple[list[np.ndarray], list[np.ndarray]]:
    """A speaker's utterances in order: the first joined into PASSAGES passages, the rest into notes."""
    passages, held, at = [], [], 0
    while at < len(clips) and len(passages) < PASSAGES:
        held.append(clips[at])
        at += 1
        if sum(len(one) for one in held) >= PASSAGE_S * grid.SAMPLE_RATE_HZ:
            passages.append(np.concatenate(held)[: int(NOTE_MAX_S * grid.SAMPLE_RATE_HZ)])
            held = []
    return passages, joined(clips[at:], NOTE_S, NOTE_MAX_S)


def notes_survey(cfg: dict, paths: dict) -> dict:
    """The speaker service's extractor on long speech, as notes meet it: per VIVOS test speaker a voiceprint, the unit
    sum of three passages of their utterances, and the rest of theirs as notes of ten seconds, each scored against their
    own voiceprint and every other speaker's. No board: these figures bound what notes through a board reach."""
    name = load_yaml(TTS_CONFIG)["speaker_service"]["extractor"]
    by_speaker: dict[str, list[np.ndarray]] = defaultdict(list)
    for w in language_windows(cfg, paths):
        by_speaker[w.spk].append(w.samples)
    windows: list[np.ndarray] = []
    owners: list[tuple[str, bool]] = []
    for spk, clips in by_speaker.items():
        passages, notes = passages_and_notes(clips)
        if len(passages) == PASSAGES and notes:
            windows += passages + notes
            owners += [(spk, True)] * len(passages) + [(spk, False)] * len(notes)
    e = unit(refs.embed(name, cfg["extractors"][name], windows, paths["cache"], paths["cache"] / "spk_ref" / "work"))
    prints = {
        spk: unit(np.sum([e[i] for i, (who, read) in enumerate(owners) if who == spk and read], axis=0))
        for spk, _ in owners
    }
    notes = [(who, e[i]) for i, (who, read) in enumerate(owners) if not read]
    target = np.array([float(vec @ prints[who]) for who, vec in notes])
    nontarget = np.array([float(vec @ voice) for who, vec in notes for other, voice in prints.items() if other != who])
    figures: dict = {"speakers": len(prints), "notes": len(notes), "eer": eer(target, nontarget)}
    for passing in (0.01, 0.001):
        bar = threshold_at(nontarget, passing)
        figures[f"threshold_at_{passing}"] = round(bar, 4)
        figures[f"notes_kept_at_{passing}"] = round(float(np.mean(target > bar)), 4)
    figures["target_min"] = round(float(target.min()), 4)
    figures["nontarget_max"] = round(float(nontarget.max()), 4)
    return figures


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--workers", type=int, default=8, help="processes simulating the impostors' sessions")
    parser.add_argument("--onnx", action="store_true", help="write the speaker service's extractor as ONNX and stop")
    parser.add_argument("--notes", action="store_true", help="score long notes against passage voiceprints and stop")
    args = parser.parse_args(argv)
    cfg, paths = load_yaml(CONFIG), data_paths()
    if args.notes:
        print(yaml.safe_dump(notes_survey(cfg, paths), sort_keys=False))
        return 0
    if args.onnx:
        export_onnx(cfg, paths)
        print(service_speaker(load_yaml(TTS_CONFIG), paths["cache"])[1])
        return 0
    results, windows = survey(cfg, paths, args.workers)
    out = paths["cache"] / "spk_ref" / "work" / "survey.yaml"
    out.write_text(yaml.safe_dump(results, sort_keys=False), encoding="utf-8")
    print(report(results, windows, cfg))
    print(f"\n{out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
