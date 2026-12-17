"""The board simulation of KEHOACH 1.2 (E4-T8): clean speech becomes what the recogniser hears on board B.

build runs sessions of split items in rooms of a bank built once, on the microphones, the chain, log-mel and, when
asked, pitch of contracts/listen.yaml into processed/<out>/ with a manifest of sha256s; build_noise does so for noise
alone (KEHOACH 3.11); playback writes interim/playback/vivos_test.wav to play from a loudspeaker at a known place.
Run: python -m srpipe.scenes.device build <split file> <out> | playback"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import math
import multiprocessing
import os
from collections.abc import Callable
from dataclasses import dataclass, replace
from fractions import Fraction
from pathlib import Path
from signal import SIG_IGN, SIGINT
from signal import signal as set_handler

import numpy as np
import yaml
from scipy import fft as sfft
from scipy import signal

from srpipe.core import screen, splits
from srpipe.core.audio_io import ItemReader, ramped, read_wav, to_float, write_wav
from srpipe.core.config import (
    CONFIGS,
    ML_ROOT,
    NS_ENV,
    chip,
    chip_is_default,
    data_paths,
    load_device,
    ns_engine,
    ns_floor_db,
)
from srpipe.dsp.afe import hpf
from srpipe.dsp.afe.chain import PCM_FULL_SCALE, PCM_MAX, PCM_MIN, Chain, ChainConfig
from srpipe.dsp.afe.vad import Vad
from srpipe.dsp.spec.mel import Mel, MelConfig, hz_to_mel, mel_to_hz
from srpipe.dsp.spec.pitch import N_FEATURES as N_PITCH
from srpipe.dsp.spec.pitch import PitchConfig, PitchTracker
from srpipe.dsp.spec.stft import Stft
from srpipe.dsp.spec.window import sqrt_hann
from srpipe.generated import afe, array, grid
from srpipe.generated.listen import HASH as LISTEN_HASH
from srpipe.generated.listen import UTTERANCE_GAP_HOPS, UTTERANCE_LEAD_HOPS, UTTERANCE_MIN_HOPS, WINDOW_HOPS
from srpipe.metrics import mic_pair
from srpipe.scenes import room, swift_pitch

HOP = grid.HOP_SAMPLES
FS = grid.SAMPLE_RATE_HZ
# Datasheets state sensitivity for 1 Pa; pyroomacoustics scales an image by 1 / its distance in metres.
SENSITIVITY_SPL_DB = 94.0
TALKER_REFERENCE_M = 1.0
# drv_audio reads a 32-bit I2S slot holding the sample left aligned.
SLOT_FRACTION_BITS = 31
# The chain's iSTFT hands a hop out one hop after it came in.
CHAIN_LAG_HOPS = 1
A_WEIGHT_GRID_POINTS = 4097
# Speeds draw from their own stream, so a build with speeds keeps the rooms, levels and noise of one without.
ROOM_STREAM, SESSION_STREAM, SPEED_STREAM, AGC_STREAM = 1, 2, 3, 4
SPEED_DENOMINATOR = 100  # resampling ratios as small fractions: 1.1 is 10/11
TALKER, NOISE = 0, 1
CLEAN_ORIGINS = frozenset({"public", "synth"})
CUTS = ("pads", "listen")  # clip plus pads, or the board's window (KEHOACH 1.2)
LISTEN_CUT_VAD = "talker"  # the vad the listen cut runs on (KEHOACH 1.2)
ROOT_OF = {"public": "raw", "synth": "interim"}  # where a split row's item lies, by origin (KEHOACH 4.4.1)
FLOOR_KIND = "probe"  # no gate scores a probe: a floor never leaks a test
NOISE_DRAWS = ("seed", "session_s", "spl_1m_db", "gap_s", "sessions_per_shard")  # all a noise build reads of its spec
FLOOR_BANDS_HZ = ((50, 300), (300, 1000), (1000, 2000), (2000, 4000), (4000, 8000))
LEVEL_GROUPS = 5  # equal runs of mel bands the speech comparison reports

SPEECH = Path("speech") / "vivos" / "test"
OUT = Path("playback") / "vivos_test.wav"
LEVEL_DBFS = -23.0
PEAK_MAX = 0.9
PAUSE_S = 0.6


@dataclass(frozen=True)
class Microphones:
    """Board B's pair: ch0 hears what ch1 hears through calib/bal (ch1 x gains = ch0), whose frequency, level and
    unwrapped phase set that response between the bins; self noise is white, its RMS set by an A-weighted level."""

    gains: np.ndarray
    freqs_hz: np.ndarray
    level_db: np.ndarray
    phase_rad: np.ndarray
    sensitivity_dbfs: float
    self_noise_rms: float
    pcm_shift: int


def read_balance(path: Path) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """calib/bal as srhost.calib saves it: gains per bin, and their frequency, level in dB and unwrapped phase."""
    lines = [line for line in path.read_text(encoding="utf-8").splitlines() if line and not line.startswith("#")]
    rows = list(csv.DictReader(lines))
    if len(rows) != grid.N_BINS:
        raise ValueError(f"{path}: {len(rows)} bins, the grid has {grid.N_BINS}")
    col = {key: np.array([float(r[key]) for r in rows]) for key in ("freq_hz", "re", "im", "level_db", "phase_deg")}
    gains = (col["re"] + 1j * col["im"]).astype(np.complex64)
    return gains, col["freq_hz"], col["level_db"], np.unwrap(np.radians(col["phase_deg"]))


def white_rms(level_dbfs_a: float) -> float:
    """RMS of white noise over 0 .. FS/2 whose A-weighted level is level_dbfs_a."""
    freqs = np.linspace(0.0, FS / 2, A_WEIGHT_GRID_POINTS)
    weight = 10.0 ** (mic_pair.a_weighting_db(freqs) / 10.0)
    return math.sqrt(10.0 ** (level_dbfs_a / 10.0) / float(np.mean(weight)))


def load_microphones(cfg: dict) -> Microphones:
    """The microphone block of the config; the balance path is from the repo root."""
    gains, freqs, level, phase = read_balance(ML_ROOT.parent / cfg["balance"])
    return Microphones(
        gains, freqs, level, phase, cfg["sensitivity_dbfs"], white_rms(cfg["self_noise_dbfs_a"]), cfg["pcm_shift"]
    )


def respond(air: np.ndarray, mics: Microphones) -> np.ndarray:
    """The pair's outputs (2, samples) for the sound at each microphone's place, given in full scale of a microphone
    at the datasheet sensitivity, ahead of their own noise: ch0 through the calib/bal response, the louder microphone
    kept at that sensitivity."""
    n = air.shape[1]
    size = sfft.next_fast_len(n + 2 * grid.FFT_SIZE)
    freqs = np.fft.rfftfreq(size, 1.0 / FS)
    level = np.interp(freqs, mics.freqs_hz, mics.level_db)
    response = 10.0 ** (level / 20.0) * np.exp(1j * np.interp(freqs, mics.freqs_hz, mics.phase_rad))
    ch0 = sfft.irfft(sfft.rfft(air[0], size) * response, size)[:n]
    louder = max(1.0, float(np.median(np.abs(mics.gains))))
    return np.stack([ch0, air[1]]) / louder


@dataclass(frozen=True)
class Floor:
    """Board B's own floor as it captured it in a quiet room at the product's pcm_shift: one (2, samples) array a
    session, in respond's scale, so a floored shift of the sum gives back its samples exactly."""

    sessions: list[np.ndarray]


def load_floor(cfg: dict, raw_root: Path, pcm_shift: int) -> Floor:
    """The floor sessions of the config under raw/device/<board>/: each a probe at pcm_shift, which no gate scores."""
    sessions = []
    for name in cfg["sessions"]:
        folder = raw_root / "device" / cfg["board"] / name
        meta = json.loads((folder / "session.json").read_text(encoding="utf-8"))
        if meta["kind"] != FLOOR_KIND or meta["pcm_shift"] != pcm_shift:
            raise ValueError(
                f"{name} is a {meta['kind']} at pcm_shift {meta['pcm_shift']}, a floor a {FLOOR_KIND} at {pcm_shift}"
            )
        channels = [read_wav(folder / f"ch{m}.wav")[0][:, 0] for m in range(array.N_MICS)]
        n = min(len(c) for c in channels)
        scale = PCM_FULL_SCALE / 2.0 ** (SLOT_FRACTION_BITS - pcm_shift)
        sessions.append(np.stack([c[:n] for c in channels]).astype(np.float64) * scale)
    return Floor(sessions)


def floor_segment(floor: Floor, n: int, rng: np.random.Generator) -> np.ndarray:
    """n samples of one floor session from a drawn start, wrapping round its end."""
    captured = floor.sessions[int(rng.integers(len(floor.sessions)))]
    return np.take(captured, np.arange(n) + int(rng.integers(captured.shape[1])), axis=1, mode="wrap")


def digitise(x: np.ndarray, mics: Microphones, rng: np.random.Generator, floor: Floor | None = None) -> np.ndarray:
    """Interleaved int16 frames (samples, 2) from the pair's outputs (2, samples) of respond: the board's floor when
    given, else the datasheet's self noise, then drv_audio's right shift, which floors, and its saturation."""
    noise = floor_segment(floor, x.shape[1], rng) if floor else mics.self_noise_rms * rng.standard_normal(x.shape)
    pcm = np.floor((x + noise) * 2.0 ** (SLOT_FRACTION_BITS - mics.pcm_shift))
    return np.clip(pcm, PCM_MIN, PCM_MAX).astype(np.int16).T.copy()


def hear(air: np.ndarray, mics: Microphones, rng: np.random.Generator, floor: Floor | None = None) -> np.ndarray:
    """Interleaved int16 frames (samples, 2) from the sound at each microphone's place: respond, then digitise."""
    return digitise(respond(air, mics), mics, rng, floor)


def spoken_at(x: np.ndarray, speed: float) -> np.ndarray:
    """x played speed times as fast with its pitch moved along, Kaldi's speed perturbation: resampled by 1 / speed."""
    if speed == 1.0:
        return x
    ratio = Fraction(1.0 / speed).limit_denominator(SPEED_DENOMINATOR)
    return signal.resample_poly(x, ratio.numerator, ratio.denominator)


def tilted(x: np.ndarray, db_per_octave: float, from_hz: float) -> np.ndarray:
    """x through a zero-phase gain that rises db_per_octave for each octave above from_hz and is flat below."""
    octaves = np.log2(np.maximum(sfft.rfftfreq(len(x), 1.0 / FS), from_hz) / from_hz)
    return sfft.irfft(sfft.rfft(x) * 10.0 ** (db_per_octave * octaves / 20.0), len(x))


def chain_scale(mics: Microphones) -> float:
    """The chain's float sample per unit of respond's output: drv_audio's shift into int16, then the chain's division
    by full scale, with neither the floor nor the saturation."""
    return 2.0 ** (SLOT_FRACTION_BITS - mics.pcm_shift) / float(PCM_FULL_SCALE)


def slot_bins(x: np.ndarray, balance_gains: np.ndarray | None) -> np.ndarray:
    """Per hop, the bins (hops, N_BINS) the ns slot of the product's chain takes for float samples (2, n) on the
    chain's scale, n a multiple of HOP: hpf, the STFT from silence, calib/bal on ch1, the mean of the pair. Filtered
    in float64, all at once, where the chain filters float32 hop by hop (tests/test_scenes_device.py)."""
    coef = hpf.coefficients().astype(np.float64)
    y = signal.lfilter(coef[:3], np.concatenate([[1.0], coef[3:]]), np.asarray(x, dtype=np.float64), axis=-1)
    padded = np.concatenate([np.zeros((y.shape[0], grid.FFT_SIZE - HOP)), y], axis=-1)
    frames = np.lib.stride_tricks.sliding_window_view(padded, grid.FFT_SIZE, axis=-1)[:, ::HOP]
    bins = np.fft.rfft(frames * sqrt_hann(grid.FFT_SIZE).astype(np.float64), axis=-1)
    if balance_gains is not None:
        bins[1] = bins[1] * np.asarray(balance_gains, dtype=np.complex128)
    return (0.5 * (bins[0] + bins[1])).astype(np.complex64)


def diffuse_pair(u: np.ndarray, v: np.ndarray) -> np.ndarray:
    """Two channels (2, n) from two independent signals of one kind, with the coherence of a spherically isotropic
    field across the pair's spacing, sinc(2 f d / c) (contracts/array.yaml); ch0 is u."""
    n = len(u)
    size = sfft.next_fast_len(n)
    freqs = np.fft.rfftfreq(size, 1.0 / FS)
    coherence = np.sinc(2.0 * freqs * array.SPACING_M / array.SPEED_OF_SOUND_M_S)
    mixed = coherence * sfft.rfft(u, size) + np.sqrt(1.0 - coherence**2) * sfft.rfft(v, size)
    return np.stack([np.asarray(u, dtype=np.float64), sfft.irfft(mixed, size)[:n]])


def with_ns_engine(chain_cfg: ChainConfig) -> ChainConfig:
    """chain_cfg with the ns slot of the engine SRPIPE_NS names in place of the floor, its gains held at the floor of
    SRPIPE_NS_FLOOR_DB when given, unchanged without one or with a slot of its own: the net as the chip runs it, by its
    mirror on the locked blob (KEHOACH 3.9)."""
    name, floor = ns_engine(), ns_floor_db()
    if name is None or chain_cfg.ns_slot is not None:
        return chain_cfg
    # Imported here: tasks.ns builds on the board simulation that imports this module.
    if name == "gtcrn":
        from srpipe.tasks.ns.gtcrn_mirror import slot_factory
    elif name == "ulunas":
        from srpipe.tasks.ns.ulunas_mirror import slot_factory
    else:
        raise SystemExit(f"{NS_ENV}={name}: the Python chain's ns slot knows ['gtcrn', 'ulunas']")
    held = {} if floor is None else {"ns_floor_db": float(floor)}
    return replace(chain_cfg, ns_slot=slot_factory(), **held)


def listen(
    pcm: np.ndarray, chain_cfg: ChainConfig, mel: Mel, warm: np.ndarray | None = None
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """The chain over interleaved int16 frames (samples, mics), one microphone as "M": clean int16 samples, per hop its
    vad, level_dbfs and gain_db as int8, and per hop the log-mel of the clean samples (KEHOACH 3.11). With warm, the
    chain first runs over those frames and drops what they give, so it meets pcm settled, as a long-running board.
    SRPIPE_NS puts its engine in the ns slot (with_ns_engine)."""
    n_mics = pcm.shape[1]
    chain, stft = Chain("M" if n_mics == 1 else "MM", with_ns_engine(chain_cfg)), Stft()
    for hop in warm.reshape(-1, HOP * n_mics) if warm is not None else []:
        chain.process(hop)
    hops = pcm.reshape(-1, HOP * n_mics)
    clean = np.empty((len(hops), HOP), dtype=np.int16)
    figures = np.empty((len(hops), 3), dtype=np.int8)
    features = np.empty((len(hops), mel.cfg.n_bands), dtype=np.float32)
    for i, hop in enumerate(hops):
        frame = chain.process(hop)
        clean[i] = frame.pcm
        figures[i] = (frame.vad, frame.level_dbfs, frame.gain_db)
        features[i] = mel.log(stft.analyze(to_float(frame.pcm)))
    return clean.reshape(-1), figures, features


def utterances(vad: np.ndarray) -> list[tuple[int, int]]:
    """(first, last) hop of each run of vad, runs closer than listen's gap joined, those shorter than its least dropped,
    as svc_listen cuts them on a board without wake (KEHOACH 5.4)."""
    gap, least = UTTERANCE_GAP_HOPS, UTTERANCE_MIN_HOPS
    runs: list[list[int]] = []
    for hop in np.flatnonzero(vad):
        if runs and hop - runs[-1][1] <= gap:
            runs[-1][1] = int(hop)
        else:
            runs.append([int(hop), int(hop)])
    return [(a, b) for a, b in runs if b - a >= least]


def command_cut(spans: list[tuple[int, int]], longest: int | None = WINDOW_HOPS) -> list[tuple[int, int]]:
    """The first and last hop of each utterance's command window as svc_listen cuts it (KEHOACH 5.4): from listen's
    lead ahead of its first vad hop to the hop after its last, never back past the window ahead of it; a window longer
    than longest hops, listen's window unless given, reaches back that far from its end instead, and with None never."""
    out, after = [], 0
    for first, last in spans:
        end = last + 1
        start = max(first - UTTERANCE_LEAD_HOPS, after)
        if longest is not None and end + 1 - start > longest:
            start = max(end + 1 - longest, after)
        out.append((start, end))
        after = end + 1
    return out


@dataclass(frozen=True)
class Window:
    """A window cut as the board cuts a command window: its first and last hop, its first and last vad hop, and the
    clips it holds by index in their session, in order."""

    start: int
    end: int
    first_vad: int
    last_vad: int
    clips: tuple[int, ...]


def listen_windows(clip_hops: list[tuple[int, int]], vad: np.ndarray) -> tuple[list[Window], list[int]]:
    """The windows a board cuts around the clips of a session (KEHOACH 1.2): vad into utterances as svc_listen cuts
    it, clips that share an utterance in one window, opened as command_cut opens its first utterance's window and
    ended where it ends its last, never cut back; clip_hops gives each clip's [first, stop) hops. Also the clips no
    utterance reaches."""
    spans = utterances(vad)
    cuts = command_cut(spans, longest=None)
    group = list(range(len(clip_hops)))

    def root(k: int) -> int:
        while group[k] != k:
            k = group[k]
        return k

    reached: list[list[int]] = [[] for _ in clip_hops]
    for u, (first, last) in enumerate(spans):
        hit = [k for k, (a, stop) in enumerate(clip_hops) if first < stop and last >= a]
        for k in hit:
            reached[k].append(u)
            group[root(k)] = root(hit[0])
    members: dict[int, list[int]] = {}
    for k, us in enumerate(reached):
        if us:
            members.setdefault(root(k), []).append(k)
    windows = []
    for ks in sorted(members.values()):
        us = sorted({u for k in ks for u in reached[k]})
        windows.append(Window(cuts[us[0]][0], cuts[us[-1]][1], spans[us[0]][0], spans[us[-1]][1], tuple(ks)))
    return windows, [k for k, us in enumerate(reached) if not us]


def build_room(cfg: dict, index: int) -> tuple[np.ndarray, dict]:
    """Room index of the bank: RIRs float32 shaped (talker and noise, ch0 and ch1, taps), and its labels."""
    rooms = cfg["rooms"]
    rng = np.random.default_rng([cfg["seed"], ROOM_STREAM, index])
    p = room.place(rooms, rng, with_interferer=True)
    rt60_s = float(rng.uniform(*rooms["rt60_s"]))
    built, measured = room.fitted_room(p, rt60_s, rooms)
    taps = max(len(h) for mic in built.rir for h in mic)
    rirs = np.zeros((2, array.N_MICS, taps), dtype=np.float32)
    for m, mic in enumerate(built.rir):
        for s, h in enumerate(mic):
            rirs[s, m, : len(h)] = h
    centre = p.mics_m.mean(axis=1)
    where = {
        name: {"angle_deg": room.angle_deg(at, p.mics_m), "distance_m": float(np.linalg.norm(at - centre))}
        for name, at in (("talker", p.talker_m), ("noise", p.interferer_m))
    }
    labels = {"room": index, "room_m": p.room_m.tolist(), "rt60_target_s": rt60_s, "rt60_measured_s": float(measured)}
    return rirs, labels | where


def _write_room(job: tuple[dict, Path, int]) -> dict:
    cfg, out, index = job
    rirs, labels = build_room(cfg, index)
    np.save(out / f"room_{index:04d}.npy", rirs)
    return labels


def sha256_of(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def room_bank(cfg: dict, interim: Path, workers: int) -> Path:
    """The bank under interim/scenes/<name>/rooms/, built unless rooms.yaml there has the same seed and rooms."""
    out = interim / "scenes" / cfg["name"] / "rooms"
    index_file = out / "rooms.yaml"
    wanted = {"seed": cfg["seed"], "rooms": cfg["rooms"]}
    if index_file.exists():
        have = yaml.safe_load(index_file.read_text(encoding="utf-8"))
        if {key: have.get(key) for key in wanted} == wanted:
            return out
    out.mkdir(parents=True, exist_ok=True)
    jobs = [(cfg, out, index) for index in range(cfg["rooms"]["count"])]
    with multiprocessing.get_context("spawn").Pool(workers) as pool:
        labels = pool.map(_write_room, jobs)
    sums = {f"room_{i:04d}.npy": sha256_of(out / f"room_{i:04d}.npy") for i in range(len(jobs))}
    body = {**wanted, "labels": labels, "sha256": sums}
    index_file.write_text(yaml.safe_dump(body, allow_unicode=True, sort_keys=False), encoding="utf-8")
    return out


def active_rms(x: np.ndarray, below_peak_db: float) -> float:
    """RMS over the hops within below_peak_db of the loudest one."""
    if len(x) < HOP or not np.any(x):
        raise ValueError(f"an utterance of {len(x)} samples carries no speech")
    hops = x[: len(x) // HOP * HOP].reshape(-1, HOP)
    return math.sqrt(float(np.mean(hops[room.active_hops(x, below_peak_db)] ** 2)))


def cut_marks(cut: str) -> dict:
    """What a build records of how it cut its items, so one cut another way reads as stale: nothing for pads; for
    listen the vad it ran on and the hash of the listen.yaml whose rule and features it followed (KEHOACH 1.2)."""
    return {} if cut == "pads" else {"cut": cut, "cut_vad": LISTEN_CUT_VAD, "listen_hash": f"0x{LISTEN_HASH:08x}"}


def talker_vad(talker: np.ndarray, dry: np.ndarray, below_peak_db: float) -> np.ndarray:
    """The chain's vad per output hop on the talker alone at a microphone, brought to the agc's target over the dry
    track's active hops: the vad of a board that hears every word, which the listen cut runs on (KEHOACH 1.2)."""
    active = room.active_hops(dry, below_peak_db)
    power = float(np.mean(talker[: len(active) * HOP].reshape(-1, HOP)[active] ** 2))
    level = 10.0 ** (afe.AGC_TARGET_DBFS / 20.0) / math.sqrt(power)
    hops = (talker[: len(talker) // HOP * HOP] * level).astype(np.float32).reshape(-1, HOP)
    detector = Vad(afe.VAD_AGGRESSIVENESS)
    heard = np.zeros(len(hops), dtype=bool)
    for i, hop in enumerate(hops[: len(hops) - CHAIN_LAG_HOPS]):
        heard[i + CHAIN_LAG_HOPS] = detector.process(hop).speech
    return heard


def noise_files(cfg: dict, raw_root: Path, rejected: set[str]) -> list[list[str]]:
    """Per pool, its files as names under raw/, sorted, without those screening rejected (KEHOACH 1.2)."""
    pools = cfg["noise"]["pools"]
    listed = [sorted(str(f.relative_to(raw_root)) for f in (raw_root / p["dir"]).glob(p["glob"])) for p in pools]
    found = [[name for name in names if name not in rejected] for names in listed]
    if empty := [pool["dir"] for pool, files in zip(pools, found, strict=True) if not files]:
        raise FileNotFoundError(f"no noise under raw/ for {', '.join(empty)}")
    return found


def add_noise(
    talker: np.ndarray,
    dry: np.ndarray,
    rirs: np.ndarray,
    cfg: dict,
    pools: list[list[str]],
    raw: ItemReader,
    rng: np.random.Generator,
) -> tuple[np.ndarray, dict | None]:
    """The talker's sound plus, with the configured probability, a noise file from the room's noise source at an SNR
    drawn over the talker's active hops at ch0."""
    if rng.random() >= cfg["noise"]["probability"]:
        return talker, None
    weights = np.array([pool["weight"] for pool in cfg["noise"]["pools"]], dtype=np.float64)
    pool = int(rng.choice(len(weights), p=weights / weights.sum()))
    name = pools[pool][int(rng.integers(len(pools[pool])))]
    y = raw.read(name)
    n = talker.shape[1]
    start = int(rng.integers(max(1, len(y) - n)))
    y = np.resize(y[start:], n)
    noise = np.stack([signal.fftconvolve(y, rirs[NOISE, m])[:n] for m in range(array.N_MICS)])
    snr_db = float(rng.uniform(*cfg["noise"]["snr_db"]))
    active = room.active_hops(dry, cfg["talker"]["active_below_peak_db"])
    talker_power = float(np.mean(talker[0, : len(active) * HOP].reshape(-1, HOP)[active] ** 2))
    noise_power = float(np.mean(noise[0] ** 2))
    if not noise_power > 0:
        raise ValueError(f"{name} is silent")
    noise *= math.sqrt(talker_power / 10.0 ** (snr_db / 10.0) / noise_power)
    return talker + noise, {"pool": cfg["noise"]["pools"][pool]["dir"], "file": name, "snr_db": snr_db}


def simulate_session(
    cfg: dict,
    k: int,
    rows: list[splits.Row],
    bank: Path,
    mics: Microphones,
    pools: list[list[str]],
    readers: dict[str, ItemReader],
    floor: Floor | None = None,
    speeds: tuple[float, ...] = (),
    room: int | None = None,
) -> tuple[np.ndarray, list[tuple[int, int]], dict, np.ndarray]:
    """Session k: the interleaved int16 frames board B would capture, each utterance's [start, end) in samples, the
    session's draws, and talker_vad of its talker at ch0; bank_room indexes rooms.yaml's labels, readers read raw/ and
    interim/ by root name. With speeds, each utterance is spoken at one drawn from them, listed in draws as speeds;
    with session.agc_start_drawn, the gain the agc starts the session from as agc_start_db (KEHOACH 1.2). room puts
    the session in that room of the bank instead of the drawn one, every other draw the same."""
    rng = np.random.default_rng([cfg["seed"], SESSION_STREAM, k])
    said_at = (
        [float(v) for v in np.random.default_rng([cfg["seed"], SPEED_STREAM, k]).choice(speeds, len(rows))]
        if speeds
        else []
    )
    s, t = cfg["session"], cfg["talker"]
    drawn = int(rng.integers(cfg["rooms"]["count"]))
    entry = drawn if room is None else room
    rirs = np.load(bank / f"room_{entry:04d}.npy")
    spl_db = float(rng.uniform(*t["spl_1m_db"]))
    tilt_db = float(rng.uniform(*t["tilt_db_per_octave"]))
    at = round(s["lead_s"] * FS)
    pieces, spans = [np.zeros(at)], []
    for i, row in enumerate(rows):
        x = readers[ROOT_OF[row.origin]].read(row.item)
        x = ramped(spoken_at(x, said_at[i]) if said_at else x, t["edge_ramp_s"])
        jitter_db = float(rng.uniform(-t["jitter_db"], t["jitter_db"]))
        pieces.append(x * 10.0 ** (jitter_db / 20.0) / active_rms(x, t["active_below_peak_db"]))
        spans.append((at, at + len(x)))
        gap = round(float(rng.uniform(*s["gap_s"])) * FS)
        pieces.append(np.zeros(gap))
        at += len(x) + gap
    total = -(-(at + round(s["pad_s"] * FS)) // HOP) * HOP
    level = mics.sensitivity_dbfs + spl_db - SENSITIVITY_SPL_DB
    dry = np.concatenate([*pieces, np.zeros(total - at)]) * TALKER_REFERENCE_M * 10.0 ** (level / 20.0)
    dry = tilted(dry, tilt_db, t["tilt_from_hz"])
    talker = np.stack([signal.fftconvolve(dry, rirs[TALKER, m])[:total] for m in range(array.N_MICS)])
    air, noise = add_noise(talker, dry, rirs, cfg, pools, readers["raw"], rng)
    draws = {"session": k, "bank_room": entry, "spl_1m_db": spl_db, "tilt_db_per_octave": tilt_db, "noise": noise}
    if s.get("agc_start_drawn"):
        start_db = np.random.default_rng([cfg["seed"], AGC_STREAM, k]).uniform(0.0, afe.AGC_GAIN_MAX_DB)
        draws |= {"agc_start_db": round(float(start_db), 3)}
    heard = talker_vad(talker[0], dry, t["active_below_peak_db"])
    return hear(air, mics, rng, floor), spans, draws | ({"speeds": said_at} if said_at else {}), heard


def simulate_noise_session(
    cfg: dict,
    spec: dict,
    stream: int,
    k: int,
    names: list[str],
    bank: Path,
    mics: Microphones,
    raw: ItemReader,
    floor: Floor | None = None,
) -> tuple[np.ndarray, list[tuple[int, int, str]], dict]:
    """Session k of a stream of noise alone, spec['session_s'] long, from the noise source of a room of the bank: clips
    of names drawn one after another, each after a quiet of spec['gap_s'] and at spec['spl_1m_db'] over its loud hops;
    the interleaved int16 frames board B would capture, each clip's [start, end) in samples and name, and the draws."""
    rng = np.random.default_rng([spec["seed"], stream, k])
    entry = int(rng.integers(cfg["rooms"]["count"]))
    rirs = np.load(bank / f"room_{entry:04d}.npy")
    t = cfg["talker"]
    total = round(spec["session_s"] * FS) // HOP * HOP
    dry, spans = np.zeros(total), []
    at = round(float(rng.uniform(*spec["gap_s"])) * FS)
    while at < total:
        name = names[int(rng.integers(len(names)))]
        x = ramped(raw.read(name)[: total - at], t["edge_ramp_s"])
        if len(x) >= HOP and np.any(x):
            level = mics.sensitivity_dbfs + float(rng.uniform(*spec["spl_1m_db"])) - SENSITIVITY_SPL_DB
            dry[at : at + len(x)] = (
                x * TALKER_REFERENCE_M * 10.0 ** (level / 20.0) / active_rms(x, t["active_below_peak_db"])
            )
            spans.append((at, at + len(x), name))
        at += len(x) + round(float(rng.uniform(*spec["gap_s"])) * FS)
    air = np.stack([signal.fftconvolve(dry, rirs[NOISE, m])[:total] for m in range(array.N_MICS)])
    draws = {"session": k, "bank_room": entry}
    if cfg["session"].get("agc_start_drawn"):
        draws |= {"agc_start_db": round(float(rng.uniform(0.0, afe.AGC_GAIN_MAX_DB)), 3)}
    return hear(air, mics, rng, floor), spans, draws


def listen_noise_session(
    cfg: dict, spec: dict, stream: int, k: int, names: list[str], bank: Path, raw_root: Path
) -> tuple[np.ndarray, np.ndarray, list[tuple[int, int, str]], dict]:
    """simulate_noise_session through the product's chain, the agc starting as the session drew: per hop the vad,
    level_dbfs and gain_db, per hop the log-mel, then each clip's span and name, and the draws."""
    mics = load_microphones(cfg["microphone"])
    floor_cfg = cfg["microphone"].get("floor")
    floor = load_floor(floor_cfg, raw_root, mics.pcm_shift) if floor_cfg else None
    captured, spans, draws = simulate_noise_session(
        cfg, spec, stream, k, names, bank, mics, ItemReader(raw_root), floor
    )
    chain_cfg = replace(ChainConfig(balance_gains=mics.gains), agc_start_db=draws.get("agc_start_db"))
    _, figures, features = listen(captured, chain_cfg, Mel(MelConfig(**cfg["features"])))
    return figures, features, spans, draws


def _noise_shard(job: tuple) -> list[Path]:
    cfg, spec, raw_root, bank, out, shard, sessions, dtype = job
    features, figures, items, offset = [], [], [], 0
    for pool, stream, k, names in sessions:
        figs, feats, spans, draws = listen_noise_session(cfg, spec, stream, k, names, bank, raw_root)
        features.append(feats)
        figures.append(figs)
        clips = [name for _, _, name in spans]
        items.append({"pool": pool, "clips": clips, "frame_offset": offset, "n_frames": len(feats)} | draws)
        offset += len(feats)
    stem = out / f"shard_{shard:05d}"
    np.save(stem.with_suffix(".features.npy"), joined(features, (0, cfg["features"]["n_bands"])).astype(dtype))
    np.save(stem.with_suffix(".figures.npy"), joined(figures, (0, 3), np.int8))
    stem.with_suffix(".items.jsonl").write_text("".join(json.dumps(i) + "\n" for i in items), encoding="utf-8")
    # Written last: a shard stopped part way has no marker and is built again whole.
    shard_done(out, shard).write_text("", encoding="utf-8")
    return shard_files(out, shard, False, False)


def build_noise(
    cfg: dict,
    spec: dict,
    pools: dict[str, list[str]],
    stream: int,
    per_pool: int,
    raw_root: Path,
    interim: Path,
    out: Path,
    workers: int = 1,
    dtype: str = "float32",
) -> Path:
    """per_pool sessions of noise alone of each pool's clips, drawn from stream, into out as build writes speech:
    shards of spec's sessions_per_shard sessions, their log-mel as dtype, figures and items, then manifest.yaml; a
    finished build of the same draws is left as it is, and a stopped one goes on from its shards (KEHOACH 3.11)."""
    bank = room_bank(cfg, interim, workers)
    listed = "".join(f"{pool}\t{name}\n" for pool, names in pools.items() for name in names)
    head = {
        "config": cfg,
        "noise": {k: spec[k] for k in NOISE_DRAWS},
        "stream": stream,
        "per_pool": per_pool,
        "clips_sha256": hashlib.sha256(listed.encode("utf-8")).hexdigest(),
        "dtype": dtype,
        "rooms_sha256": sha256_of(bank / "rooms.yaml"),
        **heard_ns(),
    }
    begun, manifest = out / "build.yaml", out / "manifest.yaml"
    if begun.exists():
        kept = yaml.safe_load(begun.read_text(encoding="utf-8"))
        # A build may record its whole spec, with the workers and the pools its clips came from, which change no sample.
        if kept | {"noise": {k: kept["noise"].get(k) for k in NOISE_DRAWS}} != head:
            raise ValueError(f"{out} holds part of a build of other draws or clips: delete it or build elsewhere")
    if manifest.exists():
        return manifest
    out.mkdir(parents=True, exist_ok=True)
    begun.write_text(yaml.safe_dump(head, allow_unicode=True, sort_keys=False), encoding="utf-8")
    sessions = [
        (pool, stream, i * per_pool + j, names)
        for i, (pool, names) in enumerate(pools.items())
        for j in range(per_pool)
    ]
    per_shard = spec["sessions_per_shard"]
    shards = range(math.ceil(len(sessions) / per_shard))
    jobs = [
        (cfg, spec, raw_root, bank, out, j, sessions[j * per_shard : (j + 1) * per_shard], dtype)
        for j in shards
        if not shard_done(out, j).exists()
    ]
    with multiprocessing.get_context("spawn").Pool(workers, initializer=_ignore_interrupt) as pool:
        for k, _ in enumerate(pool.imap_unordered(_noise_shard, jobs), start=len(shards) - len(jobs) + 1):
            print(f"{out.name}: shard {k}/{len(shards)}", flush=True)
    written = [p for j in shards for p in shard_files(out, j, False, False)]
    frames = sum(len(np.load(p, mmap_mode="r")) for p in written if p.name.endswith(".features.npy"))
    body = head | {
        "sessions": len(sessions),
        "hours": round(frames * HOP / FS / 3600, 3),
        "sha256": {p.name: sha256_of(p) for p in sorted(written)},
    }
    manifest.write_text(yaml.safe_dump(body, allow_unicode=True, sort_keys=False), encoding="utf-8")
    return manifest


def item_frames(span: tuple[int, int], pads_s: tuple[float, float], n_hops: int) -> tuple[int, int, int, int]:
    """Output hops [first, stop) of an utterance with its padding before and after, and the utterance's own hops
    within them."""
    before, after = (round(pad_s * FS) for pad_s in pads_s)
    first = max(0, (span[0] - before) // HOP + CHAIN_LAG_HOPS)
    stop = min(n_hops, -(-(span[1] + after) // HOP) + CHAIN_LAG_HOPS)
    return first, stop, span[0] // HOP + CHAIN_LAG_HOPS - first, -(-span[1] // HOP) + CHAIN_LAG_HOPS - first


def cut_items(
    cut: str, spans: list[tuple[int, int]], pads_s: tuple[float, float], heard: np.ndarray
) -> list[tuple[int, int, list[int], list[int]]]:
    """Each item of a session as its output hops [first, stop), its clips by index and its speech's [first, stop)
    hops within it: each clip with pads_s around it, or with cut listen the board's windows on heard, the talker's
    vad per output hop (KEHOACH 1.2)."""
    n_hops = len(heard)
    if cut == "pads":
        out = []
        for k, span in enumerate(spans):
            first, stop, speech_first, speech_stop = item_frames(span, pads_s, n_hops)
            out.append((first, stop, [k], [speech_first, speech_stop]))
        return out
    clip_hops = [(span[0] // HOP + CHAIN_LAG_HOPS, -(-span[1] // HOP) + CHAIN_LAG_HOPS) for span in spans]
    windows, _ = listen_windows(clip_hops, heard)
    return [
        (w.start, min(w.end + 1, n_hops), list(w.clips), [w.first_vad - w.start, w.last_vad + 1 - w.start])
        for w in windows
    ]


def stream_pitch(tracker: PitchTracker, clean: np.ndarray) -> np.ndarray:
    """Pitch features (hops, 3) of a stream's clean int16 samples, the tracker reset at its first hop and run over
    every hop after, as svc_listen runs it on board (KEHOACH 3.11)."""
    tracker.reset()
    return np.stack([tracker.step(to_float(hop)) for hop in clean.reshape(-1, HOP)])


def pitch_of(spec: dict) -> Callable[[np.ndarray], np.ndarray]:
    """Pitch features (hops, 3) of a stream's clean int16 samples by the tracker spec names, built once: Kaldi's
    online tracker as stream_pitch runs it, or SwiftF0 for a pitch_source trial, int8 when spec names a row of its
    ladder (KEHOACH 3.11)."""
    if spec.get("source") == swift_pitch.SOURCE:
        detect = swift_pitch.detector(spec)
        return lambda clean: swift_pitch.features(clean, spec, detect)
    tracker = PitchTracker(PitchConfig(**spec))
    return lambda clean: stream_pitch(tracker, clean)


def link_reused(stem: Path, source: Path, features: np.ndarray, figures: np.ndarray, listing: str) -> None:
    """Hard-link the log-mel, figures and items of shard source into stem once they equal what this simulation gave,
    which leaves only its pitch to write; anything else is refused (KEHOACH 1.2)."""
    same = (
        np.array_equal(np.load(source.with_suffix(".features.npy")), features, equal_nan=True)
        and np.load(source.with_suffix(".features.npy"), mmap_mode="r").dtype == features.dtype
        and np.array_equal(np.load(source.with_suffix(".figures.npy")), figures)
        and source.with_suffix(".items.jsonl").read_text(encoding="utf-8") == listing
    )
    if not same:
        raise ValueError(
            f"{source}: its log-mel, figures or items differ from this simulation's; build without mel_from"
        )
    for kind in (".features.npy", ".figures.npy", ".items.jsonl"):
        stem.with_suffix(kind).unlink(missing_ok=True)
        os.link(source.with_suffix(kind), stem.with_suffix(kind))


def shard_files(out: Path, shard: int, with_pitch: bool, keep_pcm: bool) -> list[Path]:
    """The files a finished shard holds, in the order _shard writes them."""
    stem = out / f"shard_{shard:05d}"
    kinds = (".features.npy", ".figures.npy") + ((".pcm.npy",) if keep_pcm else ()) + (".items.jsonl",)
    return [stem.with_suffix(k) for k in kinds + ((".pitch.npy",) if with_pitch else ())]


def shard_done(out: Path, shard: int) -> Path:
    return out / f"shard_{shard:05d}.done"


def joined(parts: list[np.ndarray], empty: tuple[int, ...], dtype: type = np.float32) -> np.ndarray:
    """parts end to end, or an empty array of that shape when a shard keeps no item."""
    return np.concatenate(parts) if parts else np.zeros(empty, dtype=dtype)


def _ignore_interrupt() -> None:
    # Ctrl-C reaches every process of the terminal: the parent alone stops a build, terminating its workers.
    set_handler(SIGINT, SIG_IGN)


def _shard(job: tuple) -> list[Path]:
    cfg, roots, bank, out, shard, sessions, pools, pads_s, cut, with_pitch, keep_pcm, speeds, dtype, mel_from = job
    mics = load_microphones(cfg["microphone"])
    floor_cfg = cfg["microphone"].get("floor")
    floor = load_floor(floor_cfg, roots["raw"], mics.pcm_shift) if floor_cfg else None
    chain_cfg = ChainConfig(balance_gains=mics.gains)
    mel = Mel(MelConfig(**cfg["features"]))
    pitch = pitch_of(cfg["pitch"]) if with_pitch else None
    readers = {name: ItemReader(root) for name, root in roots.items()}
    features, figures, pcm, pitches, items, offset = [], [], [], [], [], 0
    for k, rows in sessions:
        captured, spans, draws, heard = simulate_session(cfg, k, rows, bank, mics, pools, readers, floor, speeds)
        clean, figs, feats = listen(captured, replace(chain_cfg, agc_start_db=draws.get("agc_start_db")), mel)
        heard_pitch = pitch(clean) if pitch is not None else None
        said_at = draws.pop("speeds", [])
        for first, stop, held, speech in cut_items(cut, spans, pads_s, heard):
            features.append(feats[first:stop])
            figures.append(figs[first:stop])
            pcm.append(clean[first * HOP : stop * HOP])
            if heard_pitch is not None:
                pitches.append(heard_pitch[first:stop])
            row = rows[held[0]]
            where = {"frame_offset": offset, "n_frames": stop - first, "speech_frames": speech}
            holding = {"clips": [rows[k].item for k in held]} if len(held) > 1 else {}
            spoken = {"speed": said_at[held[0]]} if said_at and len(held) == 1 else {}
            spoken |= {"speeds": [said_at[k] for k in held]} if said_at and len(held) > 1 else {}
            items.append(
                {"item": row.item, **holding, "spk": row.spk, "room": row.room, "origin": row.origin}
                | where
                | draws
                | spoken
            )
            offset += stop - first
    stem = out / f"shard_{shard:05d}"
    mels, figured = joined(features, (0, mel.cfg.n_bands)).astype(dtype), joined(figures, (0, 3), np.int8)
    listing = "".join(json.dumps(i, ensure_ascii=False) + "\n" for i in items)
    if mel_from is not None:
        link_reused(stem, mel_from / stem.name, mels, figured, listing)
    else:
        np.save(stem.with_suffix(".features.npy"), mels)
        np.save(stem.with_suffix(".figures.npy"), figured)
        stem.with_suffix(".items.jsonl").write_text(listing, encoding="utf-8")
    if keep_pcm:
        np.save(stem.with_suffix(".pcm.npy"), joined(pcm, (0,), np.int16))
    if pitch is not None:
        np.save(stem.with_suffix(".pitch.npy"), joined(pitches, (0, N_PITCH)).astype(dtype))
    # Written last: a shard stopped part way has no marker and is built again whole.
    shard_done(out, shard).write_text("", encoding="utf-8")
    return shard_files(out, shard, pitch is not None, keep_pcm)


def heard_ns() -> dict:
    """build.yaml's ns: the engine SRPIPE_NS put in the chain's ns slot, and the floor SRPIPE_NS_FLOOR_DB held its
    gains at when given, so that no build of one engine and floor goes on from, or stands in for, another's or the
    floor's (KEHOACH 3.9)."""
    name, floor = ns_engine(), ns_floor_db()
    return ({"ns": name} if name else {}) | ({"ns_floor_db": floor} if floor is not None else {})


def same_ns(body: dict) -> bool:
    """Whether a build's record heard the engine and the floor this process hears (heard_ns)."""
    heard = heard_ns()
    return all(body.get(key) == heard.get(key) for key in ("ns", "ns_floor_db"))


def heard_chip(cfg: dict, pitch: bool) -> dict:
    """build.yaml's chip: one other than chip.yaml's default when the pitch dims come from its int8 row, so that no
    build of one chip goes on from another's (KEHOACH 3.14)."""
    return {"chip": chip()["name"]} if pitch and cfg["pitch"].get("int8") and not chip_is_default() else {}


def build(
    cfg: dict,
    split_file: Path,
    raw_root: Path,
    interim: Path,
    out: Path,
    workers: int = 1,
    repeats: int = 1,
    pads_s: tuple[float, float] | None = None,
    pitch: bool = False,
    keep_pcm: bool = True,
    speeds: tuple[float, ...] = (),
    dtype: str = "float32",
    cut: str = "pads",
    mel_from: Path | None = None,
) -> Path:
    """Every item of split_file through the simulation into out, repeats times over, each pass in sessions of their
    own rooms, levels and noise; an item is a clip with pads_s around it (session.pad_s unless given), or with cut
    listen the window the board cuts around it (KEHOACH 1.2); with pitch its pitch, its clean samples unless keep_pcm
    is off, with speeds each clip spoken at one drawn from them, stored as dtype; with mel_from, a build of the same
    split and config but its pitch, the log-mel, figures and items linked from it. Then manifest.yaml, counting with
    cut listen the clips no window holds; Ctrl-C stops at once, and the same build run again goes on from its shards."""
    if cut not in CUTS or (cut == "listen" and pads_s):
        raise ValueError(f"cut {cut!r}: one of {', '.join(CUTS)}, and the listen cut takes no pads_s")
    rows = splits.read_split(split_file)
    if foreign := sorted({row.origin for row in rows} - CLEAN_ORIGINS):
        raise ValueError(f"{split_file}: the simulation takes clean speech, not origin {', '.join(foreign)}")
    rejected = screen.rejected(interim)
    if unscreened := [row.item for row in rows if row.item in rejected]:
        raise ValueError(f"{split_file}: {len(unscreened)} items screening rejected, e.g. {unscreened[0]}")
    bank = room_bank(cfg, interim, workers)
    rows = rows * repeats
    per = cfg["session"]["items"]
    sessions = [(k, rows[i : i + per]) for k, i in enumerate(range(0, len(rows), per))]
    per_shard = cfg["sessions_per_shard"]
    pools = noise_files(cfg, raw_root, set(rejected))
    floor_cfg = cfg["microphone"].get("floor")
    floor_sha256 = {}
    if floor_cfg:
        load_floor(floor_cfg, raw_root, cfg["microphone"]["pcm_shift"])
        floor_files = [Path(name) / f"ch{m}.wav" for name in floor_cfg["sessions"] for m in range(array.N_MICS)]
        floor_sha256 = {str(f): sha256_of(raw_root / "device" / floor_cfg["board"] / f) for f in floor_files}
    out.mkdir(parents=True, exist_ok=True)
    pads = pads_s or (cfg["session"]["pad_s"], cfg["session"]["pad_s"])
    head = {
        "config": cfg,
        "split": {"file": split_file.name, "sha256": sha256_of(split_file)},
        "repeats": repeats,
        **({"pads_s": list(pads)} if pads_s else {}),
        **({"pitch": True} if pitch else {}),
        **heard_chip(cfg, pitch),
        **heard_ns(),
        **({} if keep_pcm else {"pcm": False}),
        **({"speeds": list(speeds)} if speeds else {}),
        **({"dtype": dtype} if dtype != "float32" else {}),
        **cut_marks(cut),
        "rooms_sha256": sha256_of(bank / "rooms.yaml"),
        **({"floor_sha256": floor_sha256} if floor_sha256 else {}),
    }
    if mel_from is not None:
        reused = yaml.safe_load((mel_from / "build.yaml").read_text(encoding="utf-8"))
        unlike = {
            k for k in head.keys() | reused.keys() if k not in {"config", "chip"} and head.get(k) != reused.get(k)
        }
        unlike |= {
            k for k in cfg.keys() | reused["config"].keys() if k != "pitch" and cfg.get(k) != reused["config"].get(k)
        }
        if unlike or keep_pcm or not (mel_from / "manifest.yaml").exists():
            raise ValueError(
                f"{mel_from}: unfinished, or simulated otherwise ({', '.join(sorted(unlike))}): no log-mel to link"
            )
        head["mel_from"] = str(mel_from)
    begun = out / "build.yaml"
    if begun.exists() and yaml.safe_load(begun.read_text(encoding="utf-8")) != head:
        raise ValueError(f"{out} holds part of a build of another config or split: delete it or build elsewhere")
    begun.write_text(yaml.safe_dump(head, allow_unicode=True, sort_keys=False), encoding="utf-8")
    roots = {"raw": raw_root, "interim": interim}
    shards = range(math.ceil(len(sessions) / per_shard))
    options = (pools, pads, cut, pitch, keep_pcm, speeds, dtype, mel_from)
    jobs = [
        (cfg, roots, bank, out, j, sessions[j * per_shard : (j + 1) * per_shard], *options)
        for j in shards
        if not shard_done(out, j).exists()
    ]
    with multiprocessing.get_context("spawn").Pool(workers, initializer=_ignore_interrupt) as pool:
        try:
            for k, _ in enumerate(pool.imap_unordered(_shard, jobs), start=len(shards) - len(jobs) + 1):
                print(f"{out.name}: shard {k}/{len(shards)}", flush=True)
        except KeyboardInterrupt:
            done = sum(shard_done(out, j).exists() for j in shards)
            print(f"{out.name}: paused, {done}/{len(shards)} shards done; the same build goes on from them", flush=True)
            raise
    written = [p for j in shards for p in shard_files(out, j, pitch, keep_pcm)]
    frames = sum(len(np.load(p, mmap_mode="r")) for p in written if p.name.endswith(".features.npy"))
    body = head | {
        "items": len(rows),
        **({"unheard": len(rows) - held_clips(written)} if cut == "listen" else {}),
        "hours": round(frames * HOP / FS / 3600, 3),
        "sha256": {p.name: sha256_of(p) for p in sorted(written)},
    }
    manifest = out / "manifest.yaml"
    manifest.write_text(yaml.safe_dump(body, allow_unicode=True, sort_keys=False), encoding="utf-8")
    return manifest


def held_clips(written: list[Path]) -> int:
    """The clips the item listings among written hold, a window counting each clip it joins."""
    listings = [p for p in written if p.name.endswith(".items.jsonl")]
    items = [json.loads(line) for p in listings for line in p.read_text(encoding="utf-8").splitlines()]
    return sum(len(item.get("clips", [item["item"]])) for item in items)


def link_build(built: Path, out: Path) -> Path:
    """Hard-link every file of a finished build into out, which must hold none of them: no copy, no second run."""
    out.mkdir(parents=True, exist_ok=True)
    for f in sorted(built.iterdir()):
        os.link(f, out / f.name)
    return built


def playback(speech_root: Path, seconds: float) -> tuple[np.ndarray, list[dict]]:
    """VIVOS test utterances taken round-robin over the speakers in sorted order, each scaled to LEVEL_DBFS RMS
    (less when its peak would pass PEAK_MAX), a pause after each, until seconds; the list gives each start."""
    prompts = speech_root / "prompts.txt"
    texts = dict(line.split(" ", 1) for line in prompts.read_text(encoding="utf-8").splitlines() if " " in line)
    by_speaker = [sorted(d.glob("*.wav")) for d in sorted(p for p in (speech_root / "waves").iterdir() if p.is_dir())]
    order = [files[k] for k in range(max(map(len, by_speaker))) for files in by_speaker if k < len(files)]
    pause = np.zeros(round(PAUSE_S * grid.SAMPLE_RATE_HZ))
    pieces, items, at = [], [], 0
    for path in order:
        if at >= seconds * grid.SAMPLE_RATE_HZ:
            break
        x = read_wav(path)[0][:, 0].astype(np.float64)
        gain = min(10 ** (LEVEL_DBFS / 20) / np.sqrt(np.mean(x**2)), PEAK_MAX / np.max(np.abs(x)))
        items.append({"utterance": path.stem, "text": texts.get(path.stem, ""), "start_s": at / grid.SAMPLE_RATE_HZ})
        pieces += [x * gain, pause]
        at += len(x) + len(pause)
    return np.concatenate(pieces), items


def band_levels(x: np.ndarray) -> list[float]:
    """dBFS on the square-wave scale of float samples x in each band of FLOOR_BANDS_HZ, by Welch's method."""
    freqs, power = signal.welch(x - x.mean(), fs=FS, nperseg=2 * grid.FFT_SIZE)
    picked = [(freqs >= lo) & (freqs < hi) for lo, hi in FLOOR_BANDS_HZ]
    return [10.0 * math.log10(float(np.trapezoid(power[m], freqs[m]))) for m in picked]


def floor_table(folder: Path, sessions: list[str], cfg: dict) -> str:
    """Each channel of each session in the bands of FLOOR_BANDS_HZ, then the datasheet self noise as the simulation
    without the board's floor digitises it at the configured pcm_shift."""
    heads = " | ".join(f"{lo}-{hi} Hz" for lo, hi in FLOOR_BANDS_HZ)
    lines = [f"| Phiên | Kênh | {heads} |", "|---" * (2 + len(FLOOR_BANDS_HZ)) + "|"]
    for name in sessions:
        for m in range(array.N_MICS):
            x = read_wav(folder / name / f"ch{m}.wav")[0][:, 0].astype(np.float64)
            lines.append(f"| `{name}` | ch{m} | " + " | ".join(f"{v:.1f}" for v in band_levels(x)) + " |")
    mics = load_microphones(cfg["microphone"])
    quiet = digitise(np.zeros((2, 30 * FS)), mics, np.random.default_rng(0))[:, 0].astype(np.float64) / PCM_FULL_SCALE
    lines.append("| nhiễu tự thân datasheet | ch0 | " + " | ".join(f"{v:.1f}" for v in band_levels(quiet)) + " |")
    return "\n".join(lines)


def session_mics(folder: Path) -> np.ndarray:
    """A board session's microphones side by side, cut to whole hops: (samples, mics) int16 from ch0.wav and ch1.wav,
    or from mic.wav alone on a one-microphone board (ADR-0042)."""
    names = ["mic"] if (folder / "mic.wav").exists() else [f"ch{m}" for m in range(array.N_MICS)]
    channels = [read_wav(folder / f"{name}.wav")[0][:, 0] for name in names]
    n = min(len(c) for c in channels) // HOP * HOP
    return (np.stack([c[:n] for c in channels], axis=1) * PCM_FULL_SCALE).astype(np.int16)


def session_speech(folder: Path, cfg: dict) -> np.ndarray:
    """Log-mel of the hops vad marks in a board session run through the product's chain."""
    chain_cfg = ChainConfig(balance_gains=load_microphones(cfg["microphone"]).gains)
    _, figures, features = listen(session_mics(folder), chain_cfg, Mel(MelConfig(**cfg["features"])))
    return features[figures[:, 0].astype(bool)]


def built_speech(folder: Path) -> np.ndarray:
    """Log-mel of every item's own hops in a finished build, its pads left out."""
    out = []
    for listing in sorted(folder.glob("*.items.jsonl")):
        features = np.load(str(listing).removesuffix(".items.jsonl") + ".features.npy", mmap_mode="r")
        for line in listing.read_text(encoding="utf-8").splitlines():
            item = json.loads(line)
            first, stop = (item["frame_offset"] + f for f in item["speech_frames"])
            out.append(np.asarray(features[first:stop]))
    return np.concatenate(out)


def levels_table(sources: list[tuple[str, np.ndarray]], cfg: dict) -> str:
    """Mean log-mel of each source's speech hops over LEVEL_GROUPS equal runs of bands, nats."""
    f = cfg["features"]
    edges = mel_to_hz(np.linspace(hz_to_mel(f["f_min_hz"]), hz_to_mel(f["f_max_hz"]), f["n_bands"] + 2))
    runs = np.array_split(np.arange(f["n_bands"]), LEVEL_GROUPS)
    heads = " | ".join(f"{edges[r[0]]:.0f}-{edges[r[-1] + 2]:.0f} Hz" for r in runs)
    lines = [f"| Nguồn | Bước tiếng | {heads} |", "|---" * (2 + LEVEL_GROUPS) + "|"]
    for name, speech in sources:
        means = " | ".join(f"{float(speech[:, r].mean()):.2f}" for r in runs)
        lines.append(f"| {name} | {len(speech)} | {means} |")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="command", required=True)
    run = sub.add_parser("build", help="simulate every item of a split file into processed/<out>/")
    run.add_argument("split", type=Path, help="a split file: item, spk, room, origin per line")
    run.add_argument("out", help="under processed/, e.g. command/train_v1")
    run.add_argument("--config", type=Path, default=CONFIGS / "scenes" / "device.yaml")
    run.add_argument("--workers", type=int, default=4)
    run.add_argument("--repeats", type=int, default=1, help="passes over the split, each in other sessions")
    make = sub.add_parser("playback", help="write interim/playback/vivos_test.wav and its JSON")
    make.add_argument("--seconds", type=float, default=60.0)
    bands = sub.add_parser("floor", help="band levels of board sessions beside the datasheet self noise (E4-T8)")
    bands.add_argument("sessions", nargs="+", help="session names under raw/device/<board>/")
    bands.add_argument("--board", default="board_b")
    speech = sub.add_parser("levels", help="speech log-mel of board sessions beside finished builds (E4-T8)")
    speech.add_argument("--sessions", nargs="*", default=[], help="session names under raw/device/<board>/")
    speech.add_argument("--built", nargs="*", default=[], help="finished builds under processed/")
    speech.add_argument("--board", default="board_b")
    args = parser.parse_args(argv)
    paths = data_paths()
    if args.command == "build":
        cfg = load_device(args.config)
        out = paths["processed"] / args.out
        print(build(cfg, args.split, paths["raw"], paths["interim"], out, args.workers, args.repeats))
        return 0
    if args.command == "levels":
        cfg = load_device(CONFIGS / "scenes" / "device.yaml")
        board = paths["raw"] / "device" / args.board
        sources = [(f"`{name}`", session_speech(board / name, cfg)) for name in args.sessions]
        sources += [(f"`{name}`", built_speech(paths["processed"] / name)) for name in args.built]
        print(levels_table(sources, cfg))
        return 0
    if args.command == "floor":
        print(
            floor_table(
                paths["raw"] / "device" / args.board, args.sessions, load_device(CONFIGS / "scenes" / "device.yaml")
            )
        )
        return 0
    signal_, items = playback(paths["raw"] / SPEECH, args.seconds)
    out = paths["interim"] / OUT
    write_wav(out, signal_)
    meta = {"source": str(SPEECH), "level_dbfs": LEVEL_DBFS, "pause_s": PAUSE_S, "items": items}
    out.with_suffix(".json").write_text(json.dumps(meta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"{out}: {len(signal_) / grid.SAMPLE_RATE_HZ:.1f} s, {len(items)} utterances")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
