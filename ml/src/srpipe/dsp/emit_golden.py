"""Write the golden cases of the pure dsp blocks into contracts/golden/<block>/ (KEHOACH 3.14, 4.2).

Run from ml/: uv run python -m srpipe.dsp.emit_golden. Output is deterministic, so a re-run on an
unchanged reference rewrites the same bytes, which ml/tests/test_emit_golden.py checks.
"""

from __future__ import annotations

import argparse
from dataclasses import replace
from pathlib import Path

import numpy as np
import scipy.signal

from srpipe.core.config import CONFIGS, front_of, load_yaml
from srpipe.dsp.afe import aec, agc, balance, bss, chain, doa, gsc, hpf, ns_omlsa, vad
from srpipe.dsp.spec import mel, pitch, silero_front, spk_fbank, stft, swift_dims, swift_front
from srpipe.generated import afe, array, grid, listen
from srpipe.golden.gold import write_gold

REPO_ROOT = Path(__file__).resolve().parents[4]
GOLDEN_ROOT = REPO_ROOT / "contracts" / "golden"
STFT_HOPS = 16
NEGATIVE_HOPS = 4
SEED = 20260926
MEL_FRAMES = 8
CHAIN_HOPS = 16
CHAIN_RESET_HOP = 8
CHAIN_MODULES_HOPS = 192
# The reset column of a chain case, per hop: 0 runs on, 1 resets ahead of the hop, 2 resumes (KEHOACH 4.5.5).
CHAIN_RESET = 1
CHAIN_RESUME = 2
CHAIN_RESUME_HOPS = (72, 108)
CHAIN_FRAME_FIELDS = ("pcm", "seq", "doa_deg", "doa_conf", "vad", "level_dbfs", "gain_db", "flags")
CHAIN_BSS_HOPS = 160
CHAIN_BSS_CLICK_HOPS = 3  # a key stroke's run of the raw vad
CHAIN_BSS_RESUME_HOP = 140
HPF_HOPS = 16
BALANCE_HOPS = 16
# Every vad case outlives the 100-hop window of the minimum tracker.
VAD_HOPS = 160
AGC_LONG_HOPS = 128
AGC_HOPS = 48
AGC_DECAY_HOP = 8
AGC_DECAY_SAMPLES = 160
# ns cases outlive two minimum windows of IMCRA (2 x 64 hops), what a rise of the noise takes to follow.
NS_HOPS = 200
NS_RISE_HOPS = 240
NS_RISE_AT_HOP = 60
NS_ECHO_HOPS = 150
NS_SILENT_LEAD_HOPS = 20
NS_BURST_HOPS = 40
DOA_HOPS = 64
DOA_SILENT_HOPS = 16
GSC_HOPS = 64
GSC_LEARN_HOPS = 16
BSS_JITTER_STEPS = 2  # doa's grid steps an angle wanders off its talker
PITCH_HOPS = 96
SWIFT_DIMS_FRAMES = 200
PITCH_SOURCE_CONFIG = CONFIGS / "models" / "command_ctc.yaml"  # its pitch_source: SwiftF0's
PITCH_WINDOW_HOPS = 300  # past ballast_window_s: the ring of the ballast turns
PITCH_RESET_HOP = 60
LSB = 1.0 / 32768.0
MEL_CASES = (
    (mel.MelConfig(n_bands=40, f_min_hz=20.0, f_max_hz=7600.0, log_floor=1e-6), 13),
    (mel.MelConfig(n_bands=80, f_min_hz=0.0, f_max_hz=8000.0, log_floor=1e-10), 20),
    (mel.MelConfig(n_bands=24, f_min_hz=100.0, f_max_hz=4000.0, log_floor=1e-3), 24),
)
SPK_FBANK_SHORT_SAMPLES = 9000  # speech behind zeros: a short command window
# Values float32 holds exactly, so the C, reading them as float32, builds the same tables.
SPK_FBANK_OTHER = spk_fbank.SpkFbankConfig(
    window_samples=4000,
    frame_samples=256,
    hop_samples=128,
    fft_size=256,
    n_bands=40,
    f_min_hz=0.0,
    f_max_hz=8000.0,
    preemphasis=0.9375,
    eps=2.0**-20,
)
SPK_FBANK_FIELDS = (
    "window_samples",
    "frame_samples",
    "hop_samples",
    "fft_size",
    "n_bands",
    "f_min_hz",
    "f_max_hz",
    "preemphasis",
    "eps",
)


def _signals(rng: np.random.Generator, hops: int) -> dict[str, np.ndarray]:
    n = hops * grid.HOP_SAMPLES
    t = np.arange(n) / grid.SAMPLE_RATE_HZ
    clicks = np.zeros(n)
    clicks[:: grid.SAMPLE_RATE_HZ // 120] = 0.9
    return {
        "noise": rng.uniform(-0.5, 0.5, n),
        "tone_and_clicks": 0.4 * np.sin(2 * np.pi * 440.0 * t) + clicks * 0.5,
        "chirp": 0.5 * np.sin(2 * np.pi * (50.0 * t + (7900.0 - 50.0) / 2.0 * t**2 / t[-1])),
        "near_full_scale": rng.uniform(-0.99, 0.99, n),
    }


def stft_case(signal: np.ndarray) -> dict[str, np.ndarray]:
    """signal (hops * HOP), the bins the analyser gives (hops, N_BINS, 2) and the synthesis of those bins."""
    signal = signal.astype(np.float32)
    spectra = stft.analyze_signal(signal)
    rebuilt = stft.synthesize_signal(spectra)
    bins = np.stack([spectra.real, spectra.imag], axis=-1).astype(np.float32)
    return {"signal": signal, "bins": bins, "rebuilt": rebuilt}


def emit_stft(root: Path) -> list[Path]:
    """Four cases of STFT_HOPS hops, then a negative control whose rebuilt output is one sample late."""
    rng = np.random.default_rng(SEED)
    written = []
    for index, (_, signal) in enumerate(_signals(rng, STFT_HOPS).items()):
        path = root / "stft" / f"case_{index:03d}.gold"
        write_gold(path, stft_case(signal))
        written.append(path)
    negative = stft_case(rng.uniform(-0.5, 0.5, NEGATIVE_HOPS * grid.HOP_SAMPLES))
    negative["rebuilt"] = np.concatenate([[0.0], negative["rebuilt"][:-1]]).astype(np.float32)
    path = root / "stft" / "case_neg_000.gold"
    write_gold(path, negative)
    written.append(path)
    return written


def mel_case(cfg: mel.MelConfig, n_ceps: int, signal: np.ndarray) -> dict[str, np.ndarray]:
    """The configuration as floats, the bins of each frame, and the log-mel and MFCC the reference gives."""
    spectra = stft.analyze_signal(signal.astype(np.float32))
    bank = mel.Mel(cfg)
    log_mel = np.stack([bank.log(s) for s in spectra])
    return {
        "config": np.array([cfg.n_bands, cfg.f_min_hz, cfg.f_max_hz, cfg.log_floor, n_ceps], dtype=np.float32),
        "bins": np.stack([spectra.real, spectra.imag], axis=-1).astype(np.float32),
        "log_mel": log_mel,
        "mfcc": np.stack([bank.mfcc(frame, n_ceps) for frame in log_mel]),
    }


def emit_mel(root: Path) -> list[Path]:
    """Three configurations on noise, two tones and near silence, then a negative control one band off."""
    rng = np.random.default_rng(SEED + 1)
    n = MEL_FRAMES * grid.HOP_SAMPLES
    t = np.arange(n) / grid.SAMPLE_RATE_HZ
    inputs = (
        rng.uniform(-0.5, 0.5, n),
        0.4 * np.sin(2 * np.pi * 300.0 * t) + 0.3 * np.sin(2 * np.pi * 2500.0 * t),
        rng.uniform(-1e-4, 1e-4, n),
    )
    written = []
    for index, ((cfg, n_ceps), signal) in enumerate(zip(MEL_CASES, inputs, strict=True)):
        path = root / "mel" / f"case_{index:03d}.gold"
        write_gold(path, mel_case(cfg, n_ceps, signal))
        written.append(path)
    negative = mel_case(*MEL_CASES[0], rng.uniform(-0.5, 0.5, n))
    negative["log_mel"] = np.roll(negative["log_mel"], -1, axis=1)
    path = root / "mel" / "case_neg_000.gold"
    write_gold(path, negative)
    written.append(path)
    return written


def _voice(rng: np.random.Generator, n: int) -> np.ndarray:
    """Harmonics of a pitch gliding around 145 Hz under two formant bumps, at syllable rate, a little noise: int16."""
    t = np.arange(n) / grid.SAMPLE_RATE_HZ
    phase = 2 * np.pi * np.cumsum(145.0 + 35.0 * np.sin(2 * np.pi * 0.7 * t)) / grid.SAMPLE_RATE_HZ
    x = np.zeros(n)
    for h in range(1, 40):
        f = 145.0 * h
        x += (np.exp(-(((f - 700.0) / 300.0) ** 2)) + 0.5 * np.exp(-(((f - 2200.0) / 500.0) ** 2)) + 0.05) * np.sin(
            h * phase
        )
    x = x * (0.55 + 0.45 * np.sin(2 * np.pi * 3.0 * t)) + 0.02 * rng.standard_normal(n)
    return np.round(x / np.max(np.abs(x)) * 12000.0).astype(np.int16)


def spk_fbank_case(
    cfg: spk_fbank.SpkFbankConfig, pcm: np.ndarray, front: spk_fbank.SpkFbank | None = None, centred: bool = True
) -> dict[str, np.ndarray]:
    """The configuration as floats, the window's int16 samples and the features front gives: the reference itself
    unless a negative control passes its own; centred off keeps the time mean."""
    front = front or spk_fbank.SpkFbank(cfg)
    return {
        "config": np.array([getattr(cfg, f) for f in SPK_FBANK_FIELDS], dtype=np.float32),
        "pcm": pcm.astype(np.int16),
        "features": front.run(pcm) if centred else front.log_bands(pcm),
    }


def emit_spk_fbank(root: Path) -> list[Path]:
    """b0's front end of speaker.yaml on a voice and on a short voice behind zeros; a smaller
    configuration on silence and on noise; then three negative controls on that noise: a periodic Hamming, mel weights
    at each bin's own frequency, and the bands' time mean left on. The parity partition holds them all (KEHOACH 4.2)."""
    rng = np.random.default_rng(SEED + 17)
    cfg = spk_fbank.contract_config()
    other = SPK_FBANK_OTHER
    noise = np.round(rng.uniform(-9000.0, 9000.0, other.window_samples)).astype(np.int16)
    cases = {
        "case_000": spk_fbank_case(cfg, _voice(rng, cfg.window_samples)),
        "case_001": spk_fbank_case(cfg, spk_fbank.tail(_voice(rng, SPK_FBANK_SHORT_SAMPLES), cfg.window_samples)),
        "case_002": spk_fbank_case(other, np.zeros(other.window_samples, dtype=np.int16)),
        "case_003": spk_fbank_case(other, noise),
    }
    periodic = spk_fbank.SpkFbank(other)
    periodic.window = scipy.signal.windows.hamming(other.frame_samples, sym=False).astype(np.float32)
    own_bins = spk_fbank.SpkFbank(other)
    own_bins.weights = spk_fbank.tf_mel_weights(other, tf_spacing=False)
    cases["case_neg_000"] = spk_fbank_case(other, noise, periodic)
    cases["case_neg_001"] = spk_fbank_case(other, noise, own_bins)
    cases["case_neg_002"] = spk_fbank_case(other, noise, centred=False)
    written = []
    for name, tensors in cases.items():
        path = root / "spk_fbank" / f"{name}.gold"
        write_gold(path, tensors)
        written.append(path)
    return written


SWIFT_FRONT_HOPS = 40
SILERO_FRONT_CHUNKS = 12


def swift_front_tables() -> tuple[dict[int, np.ndarray], dict[int, swift_front.Bands]]:
    """Tables shaped as the pinned SwiftF0 model's yet built from a formula, so the golden needs no model: a periodic
    Hann window a spectrum, and BANDS triangles a spectrum on log-spaced centres from bin 1 to the last, at least one
    bin either side, each summing to 1."""
    windows, bands = {}, {}
    for n in swift_front.SIZES:
        windows[n] = (0.5 - 0.5 * np.cos(2.0 * np.pi * np.arange(n) / n)).astype(np.float32)
        bins = np.arange(n // 2 + 1)
        matrix = np.zeros((len(bins), swift_front.BANDS))
        for b, centre in enumerate(np.geomspace(1.0, n // 2, swift_front.BANDS)):
            weights = np.maximum(0.0, 1.0 - np.abs(bins - centre) / max(1.0, 0.04 * centre))
            matrix[:, b] = weights / weights.sum()
        bands[n] = swift_front.sparse(matrix.astype(np.float32))
    return windows, bands


def swift_front_case(pcm: np.ndarray, reset: np.ndarray, tables: tuple) -> dict[str, np.ndarray]:
    """The tables, a stream of int16 hops with the hops it is reset ahead of, and what SwiftFront gives at each hop:
    its frame, zeros before one is whole, and whether one came out."""
    windows, bands = tables
    front = swift_front.SwiftFront(windows, bands)
    hops = pcm.reshape(-1, grid.HOP_SAMPLES)
    out = np.zeros((len(hops), len(swift_front.SIZES), swift_front.BANDS), np.float32)
    ready = np.zeros(len(hops), np.uint8)
    for h, hop in enumerate(hops):
        if reset[h]:
            front.reset()
        frame = front.push(hop)
        if frame is not None:
            out[h], ready[h] = frame, 1
    tensors = {"pcm": pcm.astype(np.int16), "reset": reset.astype(np.uint8), "out": out, "ready": ready}
    for s, n in enumerate(swift_front.SIZES):
        tensors[f"window_{s}"] = windows[n]
        tensors[f"first_{s}"] = bands[n].first.astype(np.int32)
        tensors[f"count_{s}"] = bands[n].count.astype(np.int32)
        tensors[f"weights_{s}"] = bands[n].weights
    return tensors


def silero_front_case(samples: np.ndarray, reset: np.ndarray, window: np.ndarray) -> dict[str, np.ndarray]:
    """The window, a stream of float chunks with the chunks it is reset ahead of, and each chunk's magnitudes."""
    front = silero_front.Front(window)
    chunks = samples.reshape(-1, silero_front.CHUNK_SAMPLES)
    out = np.zeros((len(chunks), silero_front.FRAMES, silero_front.BINS), np.float32)
    for k, chunk in enumerate(chunks):
        if reset[k]:
            front.reset()
        out[k] = front.step(chunk)
    return {"samples": samples.astype(np.float32), "reset": reset.astype(np.uint8), "window": window, "out": out}


def emit_silero_front(root: Path) -> list[Path]:
    """A voice, noise, silence into a tone, and noise near full scale reset halfway, SILERO_FRONT_CHUNKS chunks each
    under a periodic Hann window, the pinned model's shape; then a negative control whose magnitudes come a chunk
    late."""
    rng = np.random.default_rng(41)
    window = 0.5 - 0.5 * np.cos(2.0 * np.pi * np.arange(silero_front.WINDOW_POINTS) / silero_front.WINDOW_POINTS)
    window = window.astype(np.float32)
    n = SILERO_FRONT_CHUNKS * silero_front.CHUNK_SAMPLES
    t = np.arange(n) / grid.SAMPLE_RATE_HZ
    tone = (0.3 * np.sin(2.0 * np.pi * 220.0 * t) * (t > t[-1] / 2)).astype(np.float32)
    no_reset = np.zeros(SILERO_FRONT_CHUNKS, np.uint8)
    halfway = no_reset.copy()
    halfway[SILERO_FRONT_CHUNKS // 2] = 1
    cases = {
        "case_000": silero_front_case(_voice(rng, n).astype(np.float32) / 32768.0, no_reset, window),
        "case_001": silero_front_case(rng.uniform(-0.3, 0.3, n).astype(np.float32), no_reset, window),
        "case_002": silero_front_case(tone, no_reset, window),
        "case_003": silero_front_case(rng.uniform(-0.99, 0.99, n).astype(np.float32), halfway, window),
    }
    negative = silero_front_case(_voice(rng, n).astype(np.float32) / 32768.0, no_reset, window)
    negative["out"] = np.concatenate([np.zeros_like(negative["out"][:1]), negative["out"][:-1]])
    cases["case_neg_000"] = negative
    written = []
    for name, tensors in cases.items():
        path = root / "silero_front" / f"{name}.gold"
        write_gold(path, tensors)
        written.append(path)
    return written


def swift_dims_config() -> swift_dims.DimsConfig:
    """The dims of the command branch's pitch_source, with listen.yaml's left context and scales."""
    return swift_dims.DimsConfig.of(front_of(load_yaml(PITCH_SOURCE_CONFIG))["pitch"])


def swift_dims_case(log_f0: np.ndarray, confidence: np.ndarray, reset: np.ndarray, cfg) -> dict[str, np.ndarray]:
    """The config, a stream of frames with the frames it is reset ahead of, and what dsp_spec_swift_dims_push gives at
    each: the dims of the frame right_frames back, zeros until one is due, and whether one came out."""
    frames = len(log_f0)
    out = np.zeros((frames, swift_dims.DIMS), np.float32)
    ready = np.zeros(frames, np.uint8)
    starts = [*np.flatnonzero(reset[1:]) + 1]
    for lo, hi in zip([0, *starts], [*starts, frames], strict=True):
        given = swift_dims.dims(log_f0[lo:hi], confidence[lo:hi], cfg)
        due = np.arange(lo + cfg.right_frames, hi)
        out[due], ready[due] = given[due - lo - cfg.right_frames], 1
    return {
        "log_f0": log_f0.astype(np.float32),
        "confidence": confidence.astype(np.float32),
        "reset": reset.astype(np.uint8),
        "config_f": np.array([cfg.confidence, cfg.pov_scale, cfg.pitch_scale, cfg.delta_scale], np.float32),
        "config_i": np.array([cfg.left_frames, cfg.right_frames], np.int32),
        "out": out,
        "ready": ready,
    }


def emit_swift_dims(root: Path) -> list[Path]:
    """Syllables split by short gaps, a gap past the look-ahead, a stream voiceless for its first 80 frames, and noise
    reset halfway, SWIFT_DIMS_FRAMES frames each; then a negative control whose dims come one frame late."""
    rng = np.random.default_rng(41)
    cfg = swift_dims_config()
    n = SWIFT_DIMS_FRAMES
    no_reset = np.zeros(n, np.uint8)
    halfway = no_reset.copy()
    halfway[n // 2] = 1

    def syllables(gaps: list[int]) -> tuple[np.ndarray, np.ndarray]:
        voiced = np.zeros(n, bool)
        at = 20
        for gap in gaps:
            voiced[at : at + 18] = True
            at += 18 + gap
        hz = 120.0 * np.exp(0.3 * np.sin(np.arange(n) / 9.0)) * (1.0 + 0.02 * rng.standard_normal(n))
        sure = np.where(voiced, rng.uniform(0.55, 0.98, n), rng.uniform(0.0, 0.45, n))
        return np.log(hz).astype(np.float32), sure.astype(np.float32)

    voiceless_lead = syllables([6, 4, 9, 6])
    voiceless_lead[1][:100] = rng.uniform(0.0, 0.45, 100).astype(np.float32)
    cases = {
        "case_000": swift_dims_case(*syllables([6, 4, 9, 6, 5, 8]), no_reset, cfg),
        "case_001": swift_dims_case(*syllables([60, 50]), no_reset, cfg),
        "case_002": swift_dims_case(*voiceless_lead, no_reset, cfg),
        "case_003": swift_dims_case(
            rng.uniform(3.5, 6.0, n).astype(np.float32), rng.uniform(0.0, 1.0, n).astype(np.float32), halfway, cfg
        ),
    }
    negative = swift_dims_case(*syllables([6, 4, 9, 6, 5, 8]), no_reset, cfg)
    negative["out"] = np.concatenate([np.zeros_like(negative["out"][:1]), negative["out"][:-1]])
    cases["case_neg_000"] = negative
    written = []
    for name, tensors in cases.items():
        path = root / "swift_dims" / f"{name}.gold"
        write_gold(path, tensors)
        written.append(path)
    return written


def emit_swift_front(root: Path) -> list[Path]:
    """A voice, noise, silence into a tone, and noise near full scale reset halfway, SWIFT_FRONT_HOPS hops each on
    the same tables; then a negative control whose frames come one hop late."""
    rng = np.random.default_rng(37)
    tables = swift_front_tables()
    n = SWIFT_FRONT_HOPS * grid.HOP_SAMPLES
    t = np.arange(n) / grid.SAMPLE_RATE_HZ
    tone = np.round(9000.0 * np.sin(2.0 * np.pi * 220.0 * t) * (t > t[-1] / 2)).astype(np.int16)
    no_reset = np.zeros(SWIFT_FRONT_HOPS, np.uint8)
    halfway = no_reset.copy()
    halfway[SWIFT_FRONT_HOPS // 2] = 1
    cases = {
        "case_000": swift_front_case(_voice(rng, n), no_reset, tables),
        "case_001": swift_front_case(np.round(rng.uniform(-9000.0, 9000.0, n)).astype(np.int16), no_reset, tables),
        "case_002": swift_front_case(tone, no_reset, tables),
        "case_003": swift_front_case(np.round(rng.uniform(-32000.0, 32000.0, n)).astype(np.int16), halfway, tables),
    }
    negative = swift_front_case(_voice(rng, n), no_reset, tables)
    negative["out"] = np.concatenate([np.zeros_like(negative["out"][:1]), negative["out"][:-1]])
    cases["case_neg_000"] = negative
    written = []
    for name, tensors in cases.items():
        path = root / "swift_front" / f"{name}.gold"
        write_gold(path, tensors)
        written.append(path)
    return written


def pitch_case(cfg: pitch.PitchConfig, signal: np.ndarray, reset: np.ndarray) -> dict[str, np.ndarray]:
    """The configuration as floats, the samples, a reset flag per hop taken before that hop, and per hop the three
    features and the newest frame's [NCCF, F0 Hz] the reference gives."""
    tracker = pitch.PitchTracker(cfg)
    hops = len(reset)
    features = np.zeros((hops, pitch.N_FEATURES), dtype=np.float32)
    raw = np.zeros((hops, 2), dtype=np.float32)
    since_reset = 0
    for h in range(hops):
        if reset[h]:
            tracker.reset()
            since_reset = 0
        features[h] = tracker.step(signal[h * grid.HOP_SAMPLES : (h + 1) * grid.HOP_SAMPLES])
        if since_reset >= pitch.LEAD_HOPS:
            raw[h] = tracker.latest
        since_reset += 1
    return {
        "config": np.array([getattr(cfg, f) for f in cfg.__dataclass_fields__], dtype=np.float32),
        "pcm": signal.astype(np.float32),
        "reset": reset.astype(np.uint8),
        "features": features,
        "raw": raw,
    }


def emit_pitch(root: Path, cfg: pitch.PitchConfig) -> list[Path]:
    """A glide, voiced bursts between pauses, noise, a quiet lead into a tone with a reset part way, a loud voice then
    2.5 s of quiet then a softer one, whose ballast forgets the loud part, then a negative control whose features
    come one hop late."""
    rng = np.random.default_rng(SEED + 11)
    n = PITCH_HOPS * grid.HOP_SAMPLES
    t = np.arange(n) / grid.SAMPLE_RATE_HZ
    glide = 2.0 * np.pi * np.cumsum(np.linspace(110.0, 240.0, n)) / grid.SAMPLE_RATE_HZ
    voiced = sum(np.sin(k * glide) / k for k in range(1, 6))
    bursts = (np.sin(2.0 * np.pi * 3.0 * t) > 0.2) * sum(np.sin(2 * np.pi * k * 180.0 * t) / k for k in range(1, 6))
    quiet_then_tone = np.where(t < t[-1] / 3, rng.uniform(-1e-3, 1e-3, n), 0.3 * np.sin(2 * np.pi * 95.0 * t))
    no_reset = np.zeros(PITCH_HOPS, dtype=np.uint8)
    reset_part_way = no_reset.copy()
    reset_part_way[PITCH_RESET_HOP] = 1
    inputs = (
        (0.3 * voiced + rng.normal(0.0, 0.01, n), no_reset),
        (0.3 * bursts + rng.normal(0.0, 0.003, n), no_reset),
        (rng.uniform(-0.5, 0.5, n), no_reset),
        (quiet_then_tone, reset_part_way),
    )
    long_t = np.arange(PITCH_WINDOW_HOPS * grid.HOP_SAMPLES) / grid.SAMPLE_RATE_HZ
    loud = 0.5 * sum(np.sin(2 * np.pi * k * 150.0 * long_t) / k for k in range(1, 6))
    soft = 0.2 * sum(np.sin(2 * np.pi * k * 120.0 * long_t) / k for k in range(1, 6))
    quiet = rng.uniform(-1e-3, 1e-3, len(long_t))
    loud_quiet_soft = np.where(long_t < 1.5, loud, np.where(long_t < 4.0, quiet, soft))
    inputs += ((loud_quiet_soft, np.zeros(PITCH_WINDOW_HOPS, dtype=np.uint8)),)
    written = []
    for index, (signal, reset) in enumerate(inputs):
        path = root / "pitch" / f"case_{index:03d}.gold"
        write_gold(path, pitch_case(cfg, signal, reset))
        written.append(path)
    negative = pitch_case(cfg, inputs[0][0], no_reset)
    negative["features"] = np.concatenate([np.zeros((1, pitch.N_FEATURES)), negative["features"][:-1]]).astype(
        np.float32
    )
    path = root / "pitch" / "case_neg_000.gold"
    write_gold(path, negative)
    written.append(path)
    return written


def _chain_inputs(rng: np.random.Generator) -> list[tuple[np.ndarray, np.ndarray, np.ndarray]]:
    """(ch0, ch1, reset flags) per case: two tones, clipped noise, a chirp with a reset, near silence."""
    n = CHAIN_HOPS * grid.HOP_SAMPLES
    t = np.arange(n) / grid.SAMPLE_RATE_HZ
    no_reset = np.zeros(CHAIN_HOPS, dtype=np.uint8)
    with_reset = no_reset.copy()
    with_reset[CHAIN_RESET_HOP] = 1
    chirp = 9000.0 * np.sin(2 * np.pi * (50.0 * t + (7900.0 - 50.0) / 2.0 * t**2 / t[-1]))
    quiet = rng.integers(-3, 4, n)
    quiet[: n // 2] = 0
    return [
        (
            8000.0 * np.sin(2 * np.pi * 440.0 * t),
            6000.0 * np.sin(2 * np.pi * 1000.0 * t) + rng.normal(0, 300, n),
            no_reset,
        ),
        (rng.uniform(-40000, 40000, n), rng.uniform(-40000, 40000, n), no_reset),
        (chirp, chirp, with_reset),
        (quiet, quiet, no_reset),
    ]


def chain_case(
    ch0: np.ndarray,
    ch1: np.ndarray | None,
    reset: np.ndarray,
    cfg: chain.ChainConfig,
    without_vad_in: bool = False,
    ref: np.ndarray | None = None,
    keep_ref_over_gaps: bool = False,
) -> dict[str, np.ndarray]:
    """Interleaved int16 input, per hop CHAIN_RESET or CHAIN_RESUME before it or 0, the afe/* settings (ns floor dB,
    agc target dBFS, vad mode), calib/bal as re, im pairs when the case has one, and every field of the frames the
    chain gives. ch1 None runs one microphone, "M", whose input is one sample wide per step (ADR-0042). ref adds the
    speaker's reference as the last channel, "MR" or "MMR". without_vad_in drops bss's second vad, so doa follows the
    output's, and keep_ref_over_gaps leaves aec's reference in place at a resume, each as a negative control."""
    pcm_min, pcm_max = np.iinfo(np.int16).min, np.iinfo(np.int16).max
    channels = [ch0] if ch1 is None else [ch0, ch1]
    mics = np.stack(channels if ref is None else [*channels, ref], axis=-1)
    interleaved = np.clip(np.rint(mics), pcm_min, pcm_max).astype(np.int16).reshape(reset.size, -1)
    ch = chain.Chain("M" * len(channels) + ("" if ref is None else "R"), cfg)
    if without_vad_in:
        ch._vad_in = None
    if keep_ref_over_gaps:
        ch._aec.flush = lambda: None
    frames = []
    for hop, flag in zip(interleaved, reset, strict=True):
        if flag == CHAIN_RESET:
            ch.reset()
        elif flag == CHAIN_RESUME:
            ch.resume()
        frames.append(ch.process(hop))
    settings = [cfg.ns_floor_db, cfg.agc_target_dbfs, cfg.vad_aggressiveness]
    calib = {} if cfg.balance_gains is None else {"gains": _pairs(cfg.balance_gains)}
    return {
        "input": interleaved,
        "reset": reset,
        "config": np.array(settings, dtype=np.float32),
        **calib,
        "pcm": np.stack([f.pcm for f in frames]),
        "seq": np.array([f.seq for f in frames], dtype=np.int32),
        "doa_deg": np.array([f.doa_deg for f in frames], dtype=np.int16),
        "doa_conf": np.array([f.doa_conf for f in frames], dtype=np.uint8),
        "vad": np.array([f.vad for f in frames], dtype=np.uint8),
        "level_dbfs": np.array([f.level_dbfs for f in frames], dtype=np.int8),
        "gain_db": np.array([f.gain_db for f in frames], dtype=np.int8),
        "flags": np.array([f.flags for f in frames], dtype=np.int32),
    }


def emit_chain(root: Path) -> list[Path]:
    """Four cases through the facade with every module off, a fifth on one microphone, then a negative control whose
    output is one sample late."""
    rng = np.random.default_rng(SEED + 2)
    plain = chain.ChainConfig(modules=())
    written = []
    for index, inputs in enumerate(_chain_inputs(rng)):
        path = root / "chain" / f"case_{index:03d}.gold"
        write_gold(path, chain_case(*inputs, plain))
        written.append(path)
    n = CHAIN_HOPS * grid.HOP_SAMPLES
    negative = chain_case(rng.normal(0, 4000, n), rng.normal(0, 4000, n), np.zeros(CHAIN_HOPS, dtype=np.uint8), plain)
    late = np.concatenate([[0], negative["pcm"].reshape(-1)[:-1]]).astype(np.int16)
    negative["pcm"] = late.reshape(negative["pcm"].shape)
    path = root / "chain" / "case_neg_000.gold"
    write_gold(path, negative)
    written.append(path)
    mono = np.random.default_rng(SEED + 17)
    t = np.arange(n) / grid.SAMPLE_RATE_HZ
    with_reset = np.zeros(CHAIN_HOPS, dtype=np.uint8)
    with_reset[CHAIN_RESET_HOP] = CHAIN_RESET
    one_mic = 30000.0 * np.sin(2 * np.pi * 700.0 * t) + mono.normal(0, 3000, n)
    path = root / "chain" / "case_004.gold"
    write_gold(path, chain_case(one_mic, None, with_reset, plain))
    written.append(path)
    return written


def _chain_modules_inputs(
    rng: np.random.Generator,
) -> list[tuple[np.ndarray, np.ndarray, np.ndarray, chain.ChainConfig]]:
    """(ch0, ch1, reset flags, configuration) per case, through the product's modules: quiet speech with pauses on
    a board whose ch1 is 11 dB down, calibrated; loud speech with bursts to full scale on a board never calibrated;
    speech on hum and DC, reset halfway; noise alone under a lower target."""
    n = CHAIN_MODULES_HOPS * grid.HOP_SAMPLES
    t = np.arange(n) / grid.SAMPLE_RATE_HZ
    no_reset = np.zeros(CHAIN_MODULES_HOPS, dtype=np.uint8)
    with_reset = no_reset.copy()
    with_reset[CHAIN_MODULES_HOPS // 2] = 1
    ch1_down = 10 ** (-11.0 / 20.0)
    pauses = np.repeat(np.arange(CHAIN_MODULES_HOPS) % 64 < 40, grid.HOP_SAMPLES)
    quiet = speechlike(rng, n, 0.01) * pauses
    floor = 3e-4 * rng.standard_normal((2, n))
    loud = speechlike(rng, n, 0.7)
    for start in rng.integers(0, n - 64, 6):
        loud[start : start + 32] = rng.uniform(-1.5, 1.5, 32)
    hum = 0.05 * np.sin(2 * np.pi * 50.0 * t) + 0.02
    voice = speechlike(rng, n, 0.1)
    board = chain.ChainConfig(balance_gains=board_like_gains())
    return [
        (32768 * (quiet + floor[0]), 32768 * (ch1_down * quiet + floor[1]), no_reset, board),
        (32768 * loud, 32768 * 0.8 * loud, no_reset, chain.ChainConfig(agc_target_dbfs=-20.0, vad_aggressiveness=3)),
        (
            32768 * (voice + hum),
            32768 * (ch1_down * voice + hum),
            with_reset,
            chain.ChainConfig(balance_gains=board_like_gains(), vad_aggressiveness=0),
        ),
        (
            32768 * 0.003 * rng.standard_normal(n),
            32768 * 0.003 * rng.standard_normal(n),
            no_reset,
            chain.ChainConfig(balance_gains=board_like_gains(), agc_target_dbfs=-30.0, vad_aggressiveness=1),
        ),
    ]


def _chain_resume_case(rng: np.random.Generator) -> dict[str, np.ndarray]:
    """Speech with pauses on a calibrated board, resumed after a short gap once in speech and once in a pause, so
    every estimate the resume keeps has moved away from its start."""
    n = CHAIN_MODULES_HOPS * grid.HOP_SAMPLES
    pauses = np.repeat(np.arange(CHAIN_MODULES_HOPS) % 64 < 40, grid.HOP_SAMPLES)
    voice = speechlike(rng, n, 0.1) * pauses
    floor = 3e-4 * rng.standard_normal((2, n))
    resumes = np.zeros(CHAIN_MODULES_HOPS, dtype=np.uint8)
    resumes[list(CHAIN_RESUME_HOPS)] = CHAIN_RESUME
    ch1_down = 10 ** (-11.0 / 20.0)
    board = chain.ChainConfig(balance_gains=board_like_gains())
    return chain_case(32768 * (voice + floor[0]), 32768 * (ch1_down * voice + floor[1]), resumes, board)


def emit_chain_modules(root: Path) -> list[Path]:
    """Five cases through the facade with the product's modules, the last resumed after two short gaps; then a
    negative control that carries calib/bal but was computed without it, and one that resets where its frames
    were computed resuming."""
    rng = np.random.default_rng(SEED + 7)
    written = []
    for index, inputs in enumerate(_chain_modules_inputs(rng)):
        path = root / "chain_modules" / f"case_{index:03d}.gold"
        write_gold(path, chain_case(*inputs))
        written.append(path)
    n = CHAIN_MODULES_HOPS * grid.HOP_SAMPLES
    voice = 32768 * speechlike(rng, n, 0.05)
    no_reset = np.zeros(CHAIN_MODULES_HOPS, dtype=np.uint8)
    negative = chain_case(voice, 10 ** (-11.0 / 20.0) * voice, no_reset, chain.ChainConfig())
    negative["gains"] = _pairs(board_like_gains())
    path = root / "chain_modules" / "case_neg_000.gold"
    write_gold(path, negative)
    written.append(path)
    resumed = _chain_resume_case(np.random.default_rng(SEED + 9))
    path = root / "chain_modules" / "case_004.gold"
    write_gold(path, resumed)
    written.append(path)
    resumed["reset"] = np.where(resumed["reset"] == CHAIN_RESUME, CHAIN_RESET, 0).astype(np.uint8)
    path = root / "chain_modules" / "case_neg_001.gold"
    write_gold(path, resumed)
    written.append(path)
    return written + _emit_chain_modules_mono(root, np.random.default_rng(SEED + 19))


def _emit_chain_modules_mono(root: Path, rng: np.random.Generator) -> list[Path]:
    """Speech with pauses on one microphone of a calibrated board, whose balance the chain must skip; then a negative
    control computed as the mean of that microphone and a silent slot, a one-microphone build still reading two."""
    n = CHAIN_MODULES_HOPS * grid.HOP_SAMPLES
    pauses = np.repeat(np.arange(CHAIN_MODULES_HOPS) % 64 < 40, grid.HOP_SAMPLES)
    voice = 32768 * (speechlike(rng, n, 0.05) * pauses + 3e-4 * rng.standard_normal(n))
    no_reset = np.zeros(CHAIN_MODULES_HOPS, dtype=np.uint8)
    board = chain.ChainConfig(balance_gains=board_like_gains())
    case = chain_case(voice, None, no_reset, board)
    path = root / "chain_modules" / "case_005.gold"
    write_gold(path, case)
    two_slots = chain_case(voice, np.zeros(n), no_reset, board)
    negative = {**case, **{name: two_slots[name] for name in CHAIN_FRAME_FIELDS}}
    negative_path = root / "chain_modules" / "case_neg_002.gold"
    write_gold(negative_path, negative)
    return [path, negative_path]


def _chain_bss_input(rng: np.random.Generator) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """ch0, ch1 and the resume flags of speech-like bursts on a calibrated board: six bursts of CHAIN_BSS_CLICK_HOPS
    from one side, then held speech from that side, a pause, and held speech from the other, resumed once in it. ch1
    lags ch0 by a sample on the first side and leads it on the other."""
    n = CHAIN_BSS_HOPS * grid.HOP_SAMPLES
    on = np.zeros(CHAIN_BSS_HOPS, dtype=bool)
    side = np.zeros(CHAIN_BSS_HOPS, dtype=np.int8)
    for k in range(6):
        start = 10 + 9 * k
        on[start : start + CHAIN_BSS_CLICK_HOPS] = True
        side[start : start + CHAIN_BSS_CLICK_HOPS] = 1
    on[70:110], side[70:110] = True, 1
    on[120:160], side[120:160] = True, -1
    voice = speechlike(rng, n, 0.1) * np.repeat(on, grid.HOP_SAMPLES)
    lag = np.concatenate([[0.0], voice[:-1]])
    lead = np.concatenate([voice[1:], [0.0]])
    per_sample = np.repeat(side, grid.HOP_SAMPLES)
    ch1 = np.where(per_sample > 0, lag, np.where(per_sample < 0, lead, voice)) * 10 ** (-11.0 / 20.0)
    floor = 3e-4 * rng.standard_normal((2, n))
    resumes = np.zeros(CHAIN_BSS_HOPS, dtype=np.uint8)
    resumes[CHAIN_BSS_RESUME_HOP] = CHAIN_RESUME
    return 32768 * (voice + floor[0]), 32768 * (ch1 + floor[1]), resumes


def emit_chain_bss(root: Path) -> list[Path]:
    """One case through the facade with the modules of the modules build and bss as its spatial stage, then a negative
    control whose doa searches on the vad of the output, which the gate silences, in place of vad_in (KEHOACH 3.8)."""
    ch0, ch1, resumes = _chain_bss_input(np.random.default_rng(SEED + 13))
    cfg = chain.ChainConfig(spatial="bss", balance_gains=board_like_gains())
    path = root / "chain_bss" / "case_000.gold"
    write_gold(path, chain_case(ch0, ch1, resumes, cfg))
    written = [path]
    path = root / "chain_bss" / "case_neg_000.gold"
    write_gold(path, chain_case(ch0, ch1, resumes, cfg, without_vad_in=True))
    written.append(path)
    return written


CHAIN_AEC_HOPS = 200
CHAIN_AEC_RESUME_HOP = 120
CHAIN_AEC_RESET_HOP = 170
CHAIN_AEC_MODULES = (*afe.MODULES, "aec")


def _chain_aec_input(rng: np.random.Generator) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """ch0, ch1, the reference and the gap flags of a speaker heard by both microphones in a room: it plays, stops past
    the filter's tail and plays on, a talker comes in over it, a short gap falls in the talk and a long one after."""
    n = CHAIN_AEC_HOPS * grid.HOP_SAMPLES
    playing = np.ones(CHAIN_AEC_HOPS, dtype=bool)
    playing[60:80] = False
    far = (0.05 * rng.standard_normal(n) * np.repeat(playing, grid.HOP_SAMPLES)).astype(np.float32)
    decay = np.exp(-np.arange(600) / 120.0)
    echoes = [room_echo(far, 0.2 * rng.standard_normal(600) * decay) for _ in range(2)]
    talking = np.zeros(CHAIN_AEC_HOPS, dtype=bool)
    talking[100:150] = True
    talker = speechlike(rng, n, 0.05) * np.repeat(talking, grid.HOP_SAMPLES)
    floor = 3e-4 * rng.standard_normal((2, n))
    gaps = np.zeros(CHAIN_AEC_HOPS, dtype=np.uint8)
    gaps[CHAIN_AEC_RESUME_HOP] = CHAIN_RESUME
    gaps[CHAIN_AEC_RESET_HOP] = CHAIN_RESET
    return 32768 * (echoes[0] + talker + floor[0]), 32768 * (echoes[1] + talker + floor[1]), 32768 * far, gaps


def emit_chain_aec(root: Path) -> list[Path]:
    """One microphone and two through the facade with aec on the reference, then two negative controls: frames of a
    chain that ignores the reference, and of one that keeps it over the short gap (KEHOACH 3.5, 4.5.5)."""
    ch0, ch1, far, gaps = _chain_aec_input(np.random.default_rng(SEED + 45))
    cfg = chain.ChainConfig(modules=CHAIN_AEC_MODULES)
    two_mics = chain.ChainConfig(modules=CHAIN_AEC_MODULES, balance_gains=board_like_gains())
    one_mic = chain_case(ch0, None, gaps, cfg, ref=far)
    no_aec = chain_case(ch0, None, gaps, chain.ChainConfig(), ref=far)
    kept_ref = chain_case(ch0, None, gaps, cfg, ref=far, keep_ref_over_gaps=True)
    cases = {
        "case_000": one_mic,
        "case_001": chain_case(ch0, ch1, gaps, two_mics, ref=far),
        "case_neg_000": {**one_mic, **{name: no_aec[name] for name in CHAIN_FRAME_FIELDS}},
        "case_neg_001": {**one_mic, **{name: kept_ref[name] for name in CHAIN_FRAME_FIELDS}},
    }
    written = []
    for name, case in cases.items():
        path = root / "chain_aec" / f"{name}.gold"
        write_gold(path, case)
        written.append(path)
    return written


def _hpf_inputs(rng: np.random.Generator) -> list[np.ndarray]:
    """(N_MICS, samples) per case: speech-like with DC, strong 50 Hz hum with DC, a chirp, near full scale."""
    n = HPF_HOPS * grid.HOP_SAMPLES
    t = np.arange(n) / grid.SAMPLE_RATE_HZ
    voiced = 0.03 * np.sin(2 * np.pi * 150.0 * t) * np.clip(np.sin(2 * np.pi * 4.0 * t), 0, None)
    hum = 0.3 * np.sin(2 * np.pi * 50.0 * t)
    chirp = 0.5 * np.sin(2 * np.pi * (20.0 * t + (7900.0 - 20.0) / 2.0 * t**2 / t[-1]))
    return [
        np.stack([voiced - 0.5 * LSB, voiced + rng.normal(0, 1e-4, n) - 1.5 * LSB]),
        np.stack([hum + 0.1, hum - 0.05]),
        np.stack([chirp, -chirp]),
        rng.uniform(-0.99, 0.99, (array.N_MICS, n)),
    ]


def hpf_case(signal: np.ndarray, cutoff_hz: float = afe.HPF_CUTOFF_HZ) -> dict[str, np.ndarray]:
    """Input and output per channel, filtered one hop per call as dsp_afe runs it, and the cutoff used."""
    signal = signal.astype(np.float32)
    filt = hpf.Hpf(cutoff_hz, signal.shape[0])
    out = np.stack(
        [
            np.concatenate([filt.process(ch, hop) for hop in np.split(signal[ch], HPF_HOPS)])
            for ch in range(signal.shape[0])
        ]
    )
    return {"input": signal, "output": out.astype(np.float32), "cutoff_hz": np.array([cutoff_hz], dtype=np.float32)}


def emit_hpf(root: Path) -> list[Path]:
    """Four cases at the contract's cutoff, then a negative control whose output is one sample late."""
    rng = np.random.default_rng(SEED + 3)
    written = []
    for index, signal in enumerate(_hpf_inputs(rng)):
        path = root / "hpf" / f"case_{index:03d}.gold"
        write_gold(path, hpf_case(signal))
        written.append(path)
    negative = hpf_case(rng.uniform(-0.5, 0.5, (array.N_MICS, HPF_HOPS * grid.HOP_SAMPLES)))
    negative["output"] = np.roll(negative["output"], 1, axis=1)
    negative["output"][:, 0] = 0.0
    path = root / "hpf" / "case_neg_000.gold"
    write_gold(path, negative)
    written.append(path)
    return written


def board_like_gains() -> np.ndarray:
    """Gains shaped like an estimate of board B: about -11 dB with a bump near 3 kHz, -0.1 sample and -2.2 degrees."""
    freqs_hz = np.arange(grid.N_BINS) * grid.SAMPLE_RATE_HZ / grid.FFT_SIZE
    level = 10 ** (-11.0 / 20.0) * (1.0 + 0.3 * np.exp(-(((freqs_hz - 3000.0) / 2400.0) ** 2)))
    omega = 2.0 * np.pi * np.arange(grid.N_BINS) / grid.FFT_SIZE
    phase = -(np.radians(-2.2) + omega * -0.1)
    phase[0] = phase[-1] = 0.0
    return (level * np.exp(1j * phase)).astype(np.complex64)


def _balance_inputs(rng: np.random.Generator) -> list[tuple[np.ndarray, np.ndarray]]:
    """(ch1 signal, gains) per case: board-like gains on noise, unit gains on a chirp, wide gains near full scale,
    board-like gains on near silence."""
    n = BALANCE_HOPS * grid.HOP_SAMPLES
    t = np.arange(n) / grid.SAMPLE_RATE_HZ
    chirp = 0.5 * np.sin(2 * np.pi * (20.0 * t + (7900.0 - 20.0) / 2.0 * t**2 / t[-1]))
    wide = 10 ** rng.uniform(-2.0, 1.0, grid.N_BINS) * np.exp(1j * rng.uniform(-np.pi, np.pi, grid.N_BINS))
    return [
        (rng.uniform(-0.5, 0.5, n), board_like_gains()),
        (chirp, np.ones(grid.N_BINS, dtype=np.complex64)),
        (rng.uniform(-0.99, 0.99, n), wide.astype(np.complex64)),
        (rng.uniform(-1e-4, 1e-4, n), board_like_gains()),
    ]


def _pairs(values: np.ndarray) -> np.ndarray:
    return np.stack([values.real, values.imag], axis=-1).astype(np.float32)


def balance_case(signal: np.ndarray, gains: np.ndarray) -> dict[str, np.ndarray]:
    """ch1 bins of each hop as the analyser gives them, the gains, and the bins after balance, as re, im pairs."""
    spectra = stft.analyze_signal(signal.astype(np.float32))
    return {"bins": _pairs(spectra), "gains": _pairs(gains), "output": _pairs(balance.apply(spectra, gains))}


def emit_balance(root: Path) -> list[Path]:
    """Four cases, then a negative control that multiplies by the conjugate of wide random gains."""
    rng = np.random.default_rng(SEED + 4)
    written = []
    for index, (signal, gains) in enumerate(_balance_inputs(rng)):
        path = root / "balance" / f"case_{index:03d}.gold"
        write_gold(path, balance_case(signal, gains))
        written.append(path)
    gains = np.exp(1j * rng.uniform(-np.pi, np.pi, grid.N_BINS)).astype(np.complex64)
    negative = balance_case(rng.uniform(-0.5, 0.5, BALANCE_HOPS * grid.HOP_SAMPLES), gains)
    spectra = negative["bins"][..., 0] + 1j * negative["bins"][..., 1]
    negative["output"] = _pairs(balance.apply(spectra, np.conj(gains)))
    path = root / "balance" / "case_neg_000.gold"
    write_gold(path, negative)
    written.append(path)
    return written


def speechlike(rng: np.random.Generator, n: int, peak: float) -> np.ndarray:
    """A voiced harmonic series with a moving pitch and syllable envelopes: speech enough for a VAD, and no voice."""
    t = np.arange(n) / grid.SAMPLE_RATE_HZ
    phase = 2 * np.pi * np.cumsum(120 + 40 * np.sin(2 * np.pi * 0.7 * t) + rng.uniform(0, 80)) / grid.SAMPLE_RATE_HZ
    voiced = sum(np.sin(k * phase) * np.exp(-k / 8) for k in range(1, 30))
    syllables = np.clip(np.sin(2 * np.pi * rng.uniform(3, 5) * t + rng.uniform(0, 6)), 0, None) ** 0.7
    x = voiced * syllables
    return peak * x / np.abs(x).max()


def _vad_inputs(rng: np.random.Generator) -> list[tuple[np.ndarray, int]]:
    """(int16 samples, aggressiveness) per case: speech over white noise, quiet speech over red noise, silence that
    is never modelled then loud bursts, noise whose level jumps."""
    n = VAD_HOPS * grid.HOP_SAMPLES
    red = np.cumsum(rng.standard_normal(n))
    red = red - np.convolve(red, np.ones(64) / 64, mode="same")
    bursts = np.zeros(n)
    bursts[n // 4 :] = speechlike(rng, n - n // 4, 0.9)
    jump = rng.standard_normal(n) * np.where(np.arange(n) < n // 2, 0.002, 0.05)
    cases = [
        (speechlike(rng, n, 0.3) + 0.01 * rng.standard_normal(n), 0),
        (speechlike(rng, n, 0.01) + 0.0005 * red / red.std(), 2),
        (bursts, 3),
        (jump, 1),
    ]
    pcm_min, pcm_max = np.iinfo(np.int16).min, np.iinfo(np.int16).max
    return [(np.clip(np.rint(x * 32768.0), pcm_min, pcm_max).astype(np.int16), a) for x, a in cases]


def vad_case(
    pcm: np.ndarray,
    aggressiveness: int,
    hangover_ms: int = afe.VAD_HANGOVER_MS,
    switch: tuple[int, int] | None = None,
    rebuilt: bool = False,
) -> dict[str, np.ndarray]:
    """int16 hops, the configuration, and per hop the six band levels, the raw decision and speech after the
    hangover; each hop enters as int16 / 32768, exact in float32 on both sides. switch is (hop, aggressiveness): the
    mode changes ahead of that hop and the config carries both; rebuilt starts a fresh detector there instead, as a
    negative control."""
    hops = pcm.reshape(-1, grid.HOP_SAMPLES)
    detector = vad.Vad(aggressiveness, hangover_ms)
    out = []
    for k, h in enumerate(hops):
        if switch is not None and k == switch[0]:
            if rebuilt:
                detector = vad.Vad(switch[1], hangover_ms)
            else:
                detector.set_aggressiveness(switch[1])
        out.append(detector.process(h.astype(np.float32) / np.float32(32768.0)))
    return {
        "pcm": hops,
        "config": np.array([aggressiveness, hangover_ms, *(switch or ())], dtype=np.int32),
        "features": np.stack([o.features for o in out]).astype(np.float32),
        "raw": np.array([o.raw for o in out], dtype=np.uint8),
        "speech": np.array([o.speech for o in out], dtype=np.uint8),
    }


def emit_vad(root: Path) -> list[Path]:
    """Four cases, then a negative control whose speech flags come one hop late."""
    rng = np.random.default_rng(SEED + 5)
    written = []
    for index, (pcm, aggressiveness) in enumerate(_vad_inputs(rng)):
        path = root / "vad" / f"case_{index:03d}.gold"
        write_gold(path, vad_case(pcm, aggressiveness))
        written.append(path)
    n = VAD_HOPS * grid.HOP_SAMPLES
    noisy = speechlike(rng, n, 0.3) + 0.01 * rng.standard_normal(n)
    negative = vad_case(np.clip(np.rint(noisy * 32768.0), -32768, 32767).astype(np.int16), 0)
    negative["speech"] = np.concatenate([[0], negative["speech"][:-1]]).astype(np.uint8)
    path = root / "vad" / "case_neg_000.gold"
    write_gold(path, negative)
    written.append(path)
    return written + _emit_vad_switch(root, np.random.default_rng(SEED + 21))


def _emit_vad_switch(root: Path, rng: np.random.Generator) -> list[Path]:
    """White noise whose mode goes from 3 to 0 halfway, right after a burst of speech (KEHOACH 3.10): the models,
    the minimum tracks, the filters and the hangover each change what follows. The negative control starts a fresh
    detector at the change, which a mode change must not do."""
    n = VAD_HOPS * grid.HOP_SAMPLES
    switch = (VAD_HOPS // 2, 0)
    x = 0.03 * rng.standard_normal(n)
    burst = slice((switch[0] - 8) * grid.HOP_SAMPLES, switch[0] * grid.HOP_SAMPLES)
    x[burst] += speechlike(rng, burst.stop - burst.start, 0.3)
    pcm = _pcm(x)
    path = root / "vad" / "case_004.gold"
    write_gold(path, vad_case(pcm, 3, switch=switch))
    negative_path = root / "vad" / "case_neg_001.gold"
    write_gold(negative_path, vad_case(pcm, 3, switch=switch, rebuilt=True))
    return [path, negative_path]


def _pcm(x: np.ndarray) -> np.ndarray:
    return np.clip(np.rint(x * 32768.0), -32768, 32767).astype(np.int16)


def _agc_inputs(rng: np.random.Generator) -> list[tuple[np.ndarray, np.ndarray, float]]:
    """(int16 samples, speech flag per hop, target dBFS) per case: quiet speech the gain climbs to, then freezes on,
    then climbs again; loud speech with bursts to full scale the limiter must hold; noise under a -20 dBFS target."""
    long_n, n = AGC_LONG_HOPS * grid.HOP_SAMPLES, AGC_HOPS * grid.HOP_SAMPLES
    quiet_flags = np.ones(AGC_LONG_HOPS, dtype=np.uint8)
    quiet_flags[64:96] = 0
    loud = speechlike(rng, n, 0.6)
    for start in rng.integers(0, n - 64, 6):
        loud[start : start + 32] = rng.uniform(-1.0, 1.0, 32)
    noise_flags = (np.arange(AGC_HOPS) % 6 < 4).astype(np.uint8)
    return [
        (_pcm(speechlike(rng, long_n, 0.01) + 1e-4 * rng.standard_normal(long_n)), quiet_flags, afe.AGC_TARGET_DBFS),
        (_pcm(loud), np.ones(AGC_HOPS, dtype=np.uint8), afe.AGC_TARGET_DBFS),
        (_pcm(0.03 * rng.standard_normal(n)), noise_flags, -20.0),
    ]


def agc_case(
    pcm: np.ndarray, speech: np.ndarray, target_dbfs: float, heed_speech: bool = True
) -> dict[str, np.ndarray]:
    """int16 hops, their speech flags and the target; every output sample and the gain of each hop."""
    hops = pcm.reshape(-1, grid.HOP_SAMPLES)
    control = agc.Agc(agc.AgcConfig(target_dbfs=target_dbfs))
    outs, gains = [], []
    for hop, flag in zip(hops, speech, strict=True):
        out, gain_db = control.process(hop.astype(np.float32) / np.float32(32768.0), bool(flag) and heed_speech)
        outs.append(out)
        gains.append(gain_db)
    return {
        "pcm": hops,
        "speech": speech.astype(np.uint8),
        "config": np.array([target_dbfs], dtype=np.float32),
        "out": np.stack(outs).astype(np.float32),
        "gain_db": np.array(gains, dtype=np.float32),
    }


def _agc_slow_decay(rng: np.random.Generator) -> tuple[np.ndarray, np.ndarray, float]:
    """Speech with one slow decay above the limit, every sample a little under the one before: far more rising
    wanted gains in a row than the look-ahead holds, which the sliding minimum must still follow."""
    n = AGC_HOPS * grid.HOP_SAMPLES
    x = speechlike(rng, n, 0.05)
    start = AGC_DECAY_HOP * grid.HOP_SAMPLES + 17
    x[start : start + AGC_DECAY_SAMPLES] = np.linspace(0.99, 0.75, AGC_DECAY_SAMPLES)
    return _pcm(x), np.ones(AGC_HOPS, dtype=np.uint8), afe.AGC_TARGET_DBFS


def emit_agc(root: Path) -> list[Path]:
    """Four cases, the last a slow decay above the limit, then a negative control computed as if every hop were
    silence, so the gain never moves."""
    rng = np.random.default_rng(SEED + 6)
    written = []
    for index, (pcm, speech, target) in enumerate(_agc_inputs(rng)):
        path = root / "agc" / f"case_{index:03d}.gold"
        write_gold(path, agc_case(pcm, speech, target))
        written.append(path)
    n = 32 * grid.HOP_SAMPLES
    negative = agc_case(
        _pcm(speechlike(rng, n, 0.01)), np.ones(32, dtype=np.uint8), afe.AGC_TARGET_DBFS, heed_speech=False
    )
    path = root / "agc" / "case_neg_000.gold"
    write_gold(path, negative)
    written.append(path)
    path = root / "agc" / "case_003.gold"
    write_gold(path, agc_case(*_agc_slow_decay(np.random.default_rng(SEED + 10))))
    written.append(path)
    return written


def ns_power(x: np.ndarray) -> np.ndarray:
    """Power of every bin of every hop, as the facade hands the ns slot."""
    spectra = stft.analyze_signal(x.astype(np.float32))
    return (spectra.real * spectra.real + spectra.imag * spectra.imag).astype(np.float32)


def ns_omlsa_case(
    power: np.ndarray, floor_db: float, echo: np.ndarray | None = None, cfg: ns_omlsa.OmlsaConfig | None = None
) -> dict[str, np.ndarray]:
    """Power per hop, the gain floor, residual echo when the case has one; the gains and speech probability."""
    model = ns_omlsa.Omlsa(cfg)
    model.set_floor(floor_db)
    echoes = echo if echo is not None else [None] * len(power)
    outs = [model.process(p, e) for p, e in zip(power, echoes, strict=True)]
    case = {"power": power, "config": np.array([floor_db], dtype=np.float32)}
    if echo is not None:
        case["echo"] = echo
    case["gain"] = np.stack([o.gain for o in outs]).astype(np.float32)
    case["speech_prob"] = np.array([o.speech_prob for o in outs], dtype=np.float32)
    return case


def _ns_inputs(rng: np.random.Generator) -> list[tuple[np.ndarray, float, np.ndarray | None]]:
    """(power, floor dB, residual echo) per case: speech bursts over white noise; quiet speech over red noise at a -6 dB
    floor; noise rising 20 dB; digital silence then faint speech at a -18 dB floor; speech with residual echo."""
    n = NS_HOPS * grid.HOP_SAMPLES
    bursts = np.repeat((np.arange(NS_HOPS) // NS_BURST_HOPS) % 2 == 1, grid.HOP_SAMPLES)
    red = np.cumsum(rng.standard_normal(n))
    red = red - np.convolve(red, np.ones(64) / 64, mode="same")
    rise = 0.003 * rng.standard_normal(NS_RISE_HOPS * grid.HOP_SAMPLES)
    rise[NS_RISE_AT_HOP * grid.HOP_SAMPLES :] *= 10.0
    lead = NS_SILENT_LEAD_HOPS * grid.HOP_SAMPLES
    faint = (0.002 * rng.standard_normal(n) + speechlike(rng, n, 0.05) * bursts) * (np.arange(n) >= lead)
    m = NS_ECHO_HOPS * grid.HOP_SAMPLES
    residual = speechlike(rng, m, 0.03)
    near = speechlike(rng, m, 0.1) * bursts[:m] + 0.005 * rng.standard_normal(m)
    return [
        (ns_power(0.01 * rng.standard_normal(n) + speechlike(rng, n, 0.2) * bursts), -12.0, None),
        (ns_power(0.02 * red / red.std() + speechlike(rng, n, 0.05) * bursts), -6.0, None),
        (ns_power(rise), -12.0, None),
        (ns_power(faint), -18.0, None),
        (ns_power(near + residual), -12.0, ns_power(residual)),
        _ns_echo_over(np.random.default_rng(SEED + 9)),
    ]


def _ns_echo_over(rng: np.random.Generator) -> tuple[np.ndarray, float, np.ndarray]:
    """A beep's residual over room noise, its estimate 30 dB too high where the beep plays: the gate's case."""
    m = NS_ECHO_HOPS * grid.HOP_SAMPLES
    tone = beeps(rng, m) * 0.01
    noise = 0.001 * rng.standard_normal(m)
    estimate = ns_power(tone * np.float32(31.6))
    return ns_power(tone + noise), -12.0, estimate


def emit_ns_omlsa(root: Path) -> list[Path]:
    """Six cases, then two negative controls: the paper's 8 ms smoothing left unsquared at the 16 ms hop, and the
    over-estimated echo case with the noise's floor in place of the echo's (KEHOACH 3.9)."""
    rng = np.random.default_rng(SEED + 8)
    written = []
    for index, (power, floor_db, echo) in enumerate(_ns_inputs(rng)):
        path = root / "ns_omlsa" / f"case_{index:03d}.gold"
        write_gold(path, ns_omlsa_case(power, floor_db, echo))
        written.append(path)
    n = NS_HOPS * grid.HOP_SAMPLES
    bursts = np.repeat((np.arange(NS_HOPS) // NS_BURST_HOPS) % 2 == 1, grid.HOP_SAMPLES)
    power = ns_power(0.01 * rng.standard_normal(n) + speechlike(rng, n, 0.2) * bursts)
    unsquared = ns_omlsa.OmlsaConfig(hop_s=0.008)
    path = root / "ns_omlsa" / "case_neg_000.gold"
    write_gold(path, {**ns_omlsa_case(power, -12.0, cfg=unsquared), "config": np.array([-12.0], dtype=np.float32)})
    written.append(path)
    power, floor_db, echo = _ns_echo_over(np.random.default_rng(SEED + 9))
    noise_floor = ns_omlsa.OmlsaConfig(echo_floor_db=floor_db)
    path = root / "ns_omlsa" / "case_neg_001.gold"
    write_gold(
        path,
        {**ns_omlsa_case(power, floor_db, echo, cfg=noise_floor), "config": np.array([floor_db], dtype=np.float32)},
    )
    written.append(path)
    return written


def plane_wave(signal: np.ndarray, angle_deg: float) -> np.ndarray:
    """(n, 2) far-field copies of signal from angle_deg: ch0 lags ch1 by tau = d cos(theta) / c (array.yaml)."""
    n = len(signal)
    freqs = np.fft.rfftfreq(2 * n, 1.0 / grid.SAMPLE_RATE_HZ)
    spectrum = np.fft.rfft(signal, 2 * n)
    tau_s = array.SPACING_M * np.cos(np.radians(angle_deg)) / array.SPEED_OF_SOUND_M_S
    shifted = [np.fft.irfft(spectrum * np.exp(-2j * np.pi * freqs * lag), 2 * n)[:n] for lag in (tau_s / 2, -tau_s / 2)]
    return np.stack(shifted, axis=-1)


def on_pcm(x: np.ndarray) -> np.ndarray:
    """x on the int16 grid of the device's PCM, at the scale of ±1: numpy's float64 sin and exp run through SVML on
    AVX-512 CPUs and land a few ulps from libm, which never crosses half a step (KEHOACH 3.14)."""
    return _pcm(x) * LSB


def doa_case(pair: np.ndarray, update: np.ndarray, cfg: doa.DoaConfig) -> dict[str, np.ndarray]:
    """Both channels' bins per hop, the update flags and the configuration; the angle and confidence after each hop."""
    bins = [stft.analyze_signal(pair[:, m].astype(np.float32)) for m in range(array.N_MICS)]
    searcher = doa.Doa(cfg)
    out = [searcher.process(bins[0][h], bins[1][h], bool(update[h])) for h in range(len(update))]
    fields = (
        cfg.spacing_m,
        cfg.speed_of_sound_m_s,
        cfg.band_min_hz,
        cfg.band_max_hz,
        cfg.grid_step_deg,
        cfg.smooth_tau_s,
    )
    return {
        "config": np.array(fields, dtype=np.float32),
        "bins0": _pairs(bins[0]),
        "bins1": _pairs(bins[1]),
        "update": update.astype(np.uint8),
        "angle": np.array([o.angle_deg for o in out], dtype=np.int32),
        "confidence": np.array([o.confidence for o in out], dtype=np.uint8),
    }


def _doa_inputs(rng: np.random.Generator) -> list[tuple[np.ndarray, np.ndarray, doa.DoaConfig]]:
    """(two channels, update flags, configuration): noise from 30 deg searched every second hop; a voice moving from
    150 to 70 deg over the full band on a 3 deg grid; noise at 100 deg under a louder voice at 20 deg on a 4 deg grid,
    whose angles have no middle; silence, then noise from the ch1 end."""
    n = DOA_HOPS * grid.HOP_SAMPLES
    every = np.arange(DOA_HOPS)
    moving = np.concatenate(
        [plane_wave(speechlike(rng, n, 0.3), 150.0)[: n // 2], plane_wave(speechlike(rng, n, 0.3), 70.0)[n // 2 :]]
    )
    late = np.zeros((n, 2))
    late[DOA_SILENT_HOPS * grid.HOP_SAMPLES :] = plane_wave(rng.uniform(-0.3, 0.3, n), 0.0)[
        DOA_SILENT_HOPS * grid.HOP_SAMPLES :
    ]
    base = doa.DoaConfig()
    return [
        (
            on_pcm(plane_wave(rng.uniform(-0.3, 0.3, n), 30.0) + 0.01 * rng.standard_normal((n, 2))),
            (every >= 4) & (every % 2 == 0),
            base,
        ),
        (
            on_pcm(moving),
            np.ones(DOA_HOPS, dtype=bool),
            replace(base, band_min_hz=0.0, band_max_hz=8000.0, grid_step_deg=3.0),
        ),
        (
            on_pcm(plane_wave(rng.uniform(-0.1, 0.1, n), 100.0) + plane_wave(speechlike(rng, n, 0.4), 20.0)),
            every % 3 == 0,
            replace(base, band_min_hz=300.0, band_max_hz=3000.0, grid_step_deg=4.0, smooth_tau_s=0.1),
        ),
        (on_pcm(late), np.ones(DOA_HOPS, dtype=bool), base),
    ]


def emit_doa(root: Path) -> list[Path]:
    """Four cases, then a negative control whose angles sit one grid step off."""
    rng = np.random.default_rng(SEED + 9)
    written = []
    for index, (pair, update, cfg) in enumerate(_doa_inputs(rng)):
        path = root / "doa" / f"case_{index:03d}.gold"
        write_gold(path, doa_case(pair, update, cfg))
        written.append(path)
    n = DOA_HOPS * grid.HOP_SAMPLES
    negative = doa_case(
        on_pcm(plane_wave(rng.uniform(-0.3, 0.3, n), 60.0)), np.ones(DOA_HOPS, dtype=bool), doa.DoaConfig()
    )
    known = negative["angle"] != doa.ANGLE_UNKNOWN_DEG
    negative["angle"][known] += round(afe.DOA_GRID_STEP_DEG)
    path = root / "doa" / "case_neg_000.gold"
    write_gold(path, negative)
    written.append(path)
    return written


def gsc_case(pair: np.ndarray, angle: np.ndarray, adapt: np.ndarray, cfg: gsc.GscConfig) -> dict[str, np.ndarray]:
    """Both channels' bins, the steering angle and learning flag of each hop, the configuration; the output bins."""
    bins = [stft.analyze_signal(pair[:, m].astype(np.float32)) for m in range(array.N_MICS)]
    canceller = gsc.Gsc(cfg)
    out = np.stack(
        [canceller.process(bins[0][h], bins[1][h], float(angle[h]), bool(adapt[h])) for h in range(len(adapt))]
    )
    return {
        "config": np.array(
            [cfg.spacing_m, cfg.speed_of_sound_m_s, cfg.step_size, cfg.leakage, cfg.weight_max], dtype=np.float32
        ),
        "bins0": _pairs(bins[0]),
        "bins1": _pairs(bins[1]),
        "angle": angle.astype(np.float32),
        "adapt": adapt.astype(np.uint8),
        "out": _pairs(out),
    }


def _gsc_inputs(rng: np.random.Generator) -> list[tuple[np.ndarray, np.ndarray, np.ndarray, gsc.GscConfig]]:
    """(two channels, angle and learning flag per hop, configuration): a voice at 90 deg under noise from 30 deg, the
    weights learning while it pauses; a steer sweeping 60 to 120 deg under a 1.0 cap and a large leak; a voice at 150
    deg under noise from 20 deg with a large step; silence, then noise, learning throughout."""
    n = GSC_HOPS * grid.HOP_SAMPLES
    hops = np.arange(GSC_HOPS)
    voice = speechlike(rng, n, 0.3)
    pauses = (hops < GSC_LEARN_HOPS) | (hops % 4 == 0)
    late = np.zeros((n, 2))
    late[n // 2 :] = plane_wave(rng.uniform(-0.3, 0.3, n), 50.0)[n // 2 :]
    base = gsc.GscConfig()
    return [
        (plane_wave(voice, 90.0) + plane_wave(rng.uniform(-0.2, 0.2, n), 30.0), np.full(GSC_HOPS, 90.0), pauses, base),
        (
            plane_wave(rng.uniform(-0.2, 0.2, n), 45.0) + plane_wave(speechlike(rng, n, 0.2), 100.0),
            60.0 + 60.0 * hops / (GSC_HOPS - 1),
            np.ones(GSC_HOPS, dtype=bool),
            replace(base, weight_max=1.0, leakage=0.01),
        ),
        (
            plane_wave(speechlike(rng, n, 0.3), 150.0) + plane_wave(rng.uniform(-0.3, 0.3, n), 20.0),
            np.full(GSC_HOPS, 150.0),
            hops % 2 == 0,
            replace(base, step_size=0.2),
        ),
        (late, np.full(GSC_HOPS, 90.0), np.ones(GSC_HOPS, dtype=bool), base),
    ]


def emit_gsc(root: Path) -> list[Path]:
    """Four cases, then a negative control whose output comes from weights that never learn."""
    rng = np.random.default_rng(SEED + 10)
    written = []
    for index, (pair, angle, adapt, cfg) in enumerate(_gsc_inputs(rng)):
        path = root / "gsc" / f"case_{index:03d}.gold"
        write_gold(path, gsc_case(pair, angle, adapt, cfg))
        written.append(path)
    pair, angle, adapt, cfg = _gsc_inputs(rng)[0]
    negative = gsc_case(pair, angle, adapt, cfg)
    negative["out"] = gsc_case(pair, angle, np.zeros_like(adapt), cfg)["out"]
    path = root / "gsc" / "case_neg_000.gold"
    write_gold(path, negative)
    written.append(path)
    return written


AEC_HOPS = 60
AEC_BEEP_HOPS = 120  # two tones and their hold, under 512 KB a case


def room_echo(far: np.ndarray, room: np.ndarray) -> np.ndarray:
    """The room's echo of far in float32, tap by tap: np.convolve's dot sums differently on each CPU."""
    echo = np.zeros(far.size, dtype=np.float32)
    for lag, tap in enumerate(np.asarray(room, dtype=np.float32)):
        echo[lag:] = echo[lag:] + tap * far[: far.size - lag]
    return echo


def aec_case(
    mic: np.ndarray, ref: np.ndarray, cfg: aec.AecConfig, learn: bool = True, kind: type[aec.Aec] = aec.Aec
) -> dict[str, np.ndarray]:
    """Microphones and reference a hop at a time; the residual of each microphone and the echo power per bin."""
    canceller = kind(cfg, learn)
    hop = aec.HOP
    outs, powers = [], []
    for h in range(ref.size // hop):
        out, power = canceller.process(mic[:, h * hop : (h + 1) * hop], ref[h * hop : (h + 1) * hop])
        outs.append(out)
        powers.append(power)
    return {
        "config": np.array([cfg.n_mics, cfg.n_partitions, cfg.bulk_delay_samples], dtype=np.float32),
        "mic": mic.astype(np.float32),
        "ref": ref.astype(np.float32),
        "out": np.concatenate(outs, axis=1),
        "residual": np.stack(powers),
    }


def beeps(rng: np.random.Generator, n: int) -> np.ndarray:
    """The command tone of tones.yaml, two 70 ms beeps of 1500 Hz 70 ms apart, every 0.8 s after a quiet start."""
    t = np.arange(n) / grid.SAMPLE_RATE_HZ
    on = np.zeros(n, dtype=bool)
    for start in np.arange(0.3, t[-1], 0.8):
        on |= ((t >= start) & (t < start + 0.07)) | ((t >= start + 0.14) & (t < start + 0.21))
    return (0.25 * np.sin(2.0 * np.pi * 1500.0 * t) * on).astype(np.float32)


def _aec_inputs(rng: np.random.Generator) -> list[tuple[np.ndarray, np.ndarray, aec.AecConfig]]:
    """Echo alone, echo over a talker, a bulk delay, two microphones, a reference that stops and starts, and the
    product's short beeps from a cold start, their room tail past the filter's length."""
    n = AEC_HOPS * aec.HOP
    far = (rng.standard_normal(n) * 0.05).astype(np.float32)
    decay = np.exp(-np.arange(600) / 120.0)
    rooms = [(rng.standard_normal(600) * decay * 0.2).astype(np.float32) for _ in range(2)]
    echo = [room_echo(far, room) for room in rooms]
    talker = (rng.standard_normal(n) * 0.03).astype(np.float32)
    talker[: n // 2] = 0.0
    shifted = np.concatenate([np.zeros(100, dtype=np.float32), echo[0][:-100]])
    gapped = far.copy()
    gapped[n // 3 : n // 2] = 0.0
    return [
        (echo[0][None], far, aec.AecConfig()),
        ((echo[0] + talker)[None], far, aec.AecConfig()),
        (shifted[None], far, aec.AecConfig(bulk_delay_samples=100)),
        (np.stack(echo), far, aec.AecConfig(n_mics=2)),
        (room_echo(gapped, rooms[0])[None], gapped, aec.AecConfig()),
        _beep_input(rng),
    ]


def _beep_input(rng: np.random.Generator) -> tuple[np.ndarray, np.ndarray, aec.AecConfig]:
    n = AEC_BEEP_HOPS * aec.HOP
    far = beeps(rng, n)
    long_room = (rng.standard_normal(4000) * np.exp(-np.arange(4000) / 1200.0) * 0.01).astype(np.float32)
    mic = room_echo(far, long_room) + (rng.standard_normal(n) * 1e-4).astype(np.float32)
    return mic[None].astype(np.float32), far, aec.AecConfig()


class _AecCutAtFilter(aec.Aec):
    """aec whose coupled residual stops when the filter rests, as before couple_hold_s: a negative control."""

    def __init__(self, cfg: aec.AecConfig, learn: bool = True) -> None:
        super().__init__(cfg, learn)
        self.hold_blocks = cfg.n_partitions


def emit_aec(root: Path) -> list[Path]:
    """Six cases, then two negative controls: a filter that never learns, and beeps whose coupled residual stops
    with the filter (KEHOACH 3.5)."""
    rng = np.random.default_rng(SEED + 44)
    written = []
    inputs = _aec_inputs(rng)
    for index, (mic, ref, cfg) in enumerate(inputs):
        path = root / "aec" / f"case_{index:03d}.gold"
        write_gold(path, aec_case(mic, ref, cfg))
        written.append(path)
    mic, ref, cfg = inputs[0]
    path = root / "aec" / "case_neg_000.gold"
    write_gold(path, aec_case(mic, ref, cfg, learn=False))
    written.append(path)
    mic, ref, cfg = inputs[-1]
    path = root / "aec" / "case_neg_001.gold"
    write_gold(path, aec_case(mic, ref, cfg, kind=_AecCutAtFilter))
    written.append(path)
    return written


BSS_FIELDS = (
    "mode",
    "keep_rule",
    "keep_deg",
    "gate_slope",
    "conf_min",
    "seats_max",
    "decision_s",
    "recheck_s",
    "first_speech_s",
    "confirm",
    "occupancy_min",
    "min_gap",
    "bins_per_gap",
    "smooth_bins",
    "prominence",
    "core_share",
    "seat_follow",
    "boundary_share_min",
    "boundary_follow",
    "seat_forget_s",
    "window_horizon_s",
    "learn_run_s",
    "update_every_hops",
    "spacing_m",
    "speed_of_sound_m_s",
    "history_s",
)


def bss_config(**over) -> bss.BssConfig:
    """The contract's bss with windows short enough for a few hundred hops, every float as float32 holds it."""
    short = {
        "decision_s": 2.0,
        "recheck_s": 0.25,
        "first_speech_s": 0.5,
        "seat_forget_s": 3.0,
        "window_horizon_s": 3.0,
        "history_s": 1.0,
    } | over
    cfg = replace(bss.BssConfig(), **short)
    return replace(
        cfg, **{f: float(np.float32(getattr(cfg, f))) for f in BSS_FIELDS if isinstance(getattr(cfg, f), float)}
    )


def bss_track(rng: np.random.Generator, plan: list[tuple[int, float | None]], conf_low: int = 20):
    """doa as the chain runs it, per hop: (angle, confidence, searched) over segments of a talker at an angle, or of
    silence, None, where doa neither searches nor moves; it searches every other hop and reads -1 until it has."""
    angle, conf, searched = [], [], []
    held, held_conf = -1, 0
    step = int(afe.DOA_GRID_STEP_DEG)
    for hops, base in plan:
        for _ in range(hops):
            h = len(angle)
            look = base is not None and h % afe.DOA_UPDATE_EVERY_HOPS == 0
            if look:
                wander = int(rng.integers(-BSS_JITTER_STEPS, BSS_JITTER_STEPS + 1)) * step
                held = int(np.clip(round(base / step) * step + wander, 0, 180))
                held_conf = int(rng.integers(conf_low, 201))
            angle.append(held)
            conf.append(held_conf)
            searched.append(look)
    return np.array(angle, dtype=np.int32), np.array(conf, dtype=np.uint8), np.array(searched, dtype=bool)


def bss_case(
    x0: np.ndarray,
    x1: np.ndarray,
    track: tuple,
    cfg: bss.BssConfig,
    by_rank: bool = False,
    back: int | None = None,
    separator_type: type = bss.Bss,
) -> dict[str, np.ndarray]:
    """One pair of bins every hop, doa per hop and the configuration; the gate, seats, directions, every seat number's
    gate and degrees, and the delayed gates of the hop history_s back after each hop, and both outputs of the last.
    by_rank numbers the seats by rising delay, back looks fewer hops back and separator_type swaps the separator, as
    negative controls."""
    angle, conf, searched = track
    separator = separator_type(cfg)
    gate, seats, dirs, number_gate, number_deg, back_gate, back_kept = [], [], [], [], [], [], []
    for h in range(len(angle)):
        y0, y1 = separator.process(x0, x1, int(angle[h]), int(conf[h]), bool(searched[h]))
        gate.append(separator.gate)
        seats.append(separator.seats)
        dirs.append(separator.directions())
        gates, degrees = separator.numbered()
        if by_rank and separator.seats >= 2:
            held = separator.number[: separator.seats]
            spare = bss.SEATS_CAP - separator.seats
            gates = [gates[n] for n in held] + [np.float32(0.0)] * spare
            degrees = [degrees[n] for n in held] + [-1] * spare
        number_gate.append(gates)
        number_deg.append(degrees)
        late, kept = separator.numbered_back(separator.history if back is None else back)
        back_gate.append(late)
        back_kept.append(kept)
    return {
        "config": np.array([getattr(cfg, f) for f in BSS_FIELDS], dtype=np.float32),
        "bins0": _pairs(x0[None]),
        "bins1": _pairs(x1[None]),
        "angle": angle,
        "confidence": conf,
        "searched": searched.astype(np.uint8),
        "gate": np.array(gate, dtype=np.float32),
        "seats": np.array(seats, dtype=np.uint8),
        "directions": np.array(dirs, dtype=np.int32),
        "number_gate": np.array(number_gate, dtype=np.float32),
        "number_deg": np.array(number_deg, dtype=np.int32),
        "back_gate": np.array(back_gate, dtype=np.float32),
        "back_kept": np.array(back_kept, dtype=np.uint8),
        "out0": _pairs(y0[None]),
        "out1": _pairs(y1[None]),
    }


def _bss_inputs(rng: np.random.Generator) -> list[tuple[tuple, bss.BssConfig]]:
    """(doa per hop, configuration): broadside, 48 and 130 deg; LEARN on them; three seats kept by most updates, two
    falling silent until one goes; 40 and 76 deg on one side, kept at 76, conf_min 60; a fourth at 60 deg joining
    three; 75 deg settling at 54 beside 140, then 140 leaving and 100 coming; three seats through a silence past
    seat_forget_s, then 90 deg alone; 48 deg, a silence past window_horizon_s, then 130: no seat from the dropped peak;
    single searches at 90 deg broken by silence, then 48 and 130: LEARN counts none of the 90s."""
    turns = [(10, None), (100, 48.0), (100, 130.0), (100, 48.0), (100, 130.0)]
    return [
        (bss_track(rng, [(10, None), (80, 48.0), (80, 130.0), (60, None), (80, 48.0)]), bss_config()),
        (bss_track(rng, turns), bss_config(mode=bss.MODE_LEARN)),
        (
            bss_track(rng, [(80, 30.0), (80, 90.0), (80, 150.0), (60, 30.0), (60, 90.0), (260, 150.0)]),
            bss_config(mode=bss.MODE_LEARN, seats_max=3, keep_rule=bss.KEEP_MOST),
        ),
        (
            bss_track(rng, [(100, 40.0), (100, 76.0), (100, 40.0), (100, 76.0)]),
            bss_config(mode=bss.MODE_LEARN, keep_deg=76.0, conf_min=60),
        ),
        (
            bss_track(rng, [(60, 30.0), (60, 90.0), (60, 150.0)] * 2 + [(60, 60.0), (60, 150.0)] * 3),
            bss_config(mode=bss.MODE_LEARN, seats_max=4),
        ),
        (
            bss_track(
                rng,
                [(30, 140.0), (30, 75.0), (30, 54.0)] * 2
                + [(60, 140.0), (100, 54.0)] * 2
                + [(80, 54.0), (80, 100.0)] * 3,
            ),
            bss_config(mode=bss.MODE_LEARN, first_speech_s=1.5),
        ),
        (
            bss_track(
                rng,
                [(60, 30.0), (60, 90.0), (60, 150.0)] * 2
                + [(250, None)]
                + [(60, 30.0), (60, 90.0), (60, 150.0), (300, 90.0), (60, 30.0), (60, 150.0)],
            ),
            bss_config(mode=bss.MODE_LEARN, seats_max=3),
        ),
        (bss_track(rng, [(100, 48.0), (250, None), (100, 130.0)]), bss_config(mode=bss.MODE_LEARN)),
        (
            bss_track(rng, [(2, 90.0), (6, None)] * 12 + [(100, 48.0), (100, 130.0)] * 2),
            bss_config(mode=bss.MODE_LEARN),
        ),
    ]


class _ForgetsOnHops(bss.Bss):
    """LEARN whose seats age on every hop, silence included: the negative control of seat_forget_s's speech clock."""

    def __init__(self, cfg: bss.BssConfig) -> None:
        super().__init__(cfg)
        self.forget = bss.rounded(float(np.float32(cfg.seat_forget_s)) * grid.SAMPLE_RATE_HZ / grid.HOP_SAMPLES)

    def process(self, x0, x1, angle_deg, confidence, update):
        self.heard = self.hop
        return super().process(x0, x1, angle_deg, confidence, update)


def emit_bss(root: Path) -> list[Path]:
    """Nine cases, then seven negative controls: the one-side case's gates as the broadside split gives them, the
    three-seat case with its seats numbered by rising delay, the learnt case's delayed gates taken a hop back, the late
    talker's case seated without waiting for confirm, the silent case's seats aged on hops, the horizon case with no
    horizon, and the single-search case counting every reading."""
    rng = np.random.default_rng(SEED + 12)
    x0 = (rng.standard_normal(grid.N_BINS) + 1j * rng.standard_normal(grid.N_BINS)).astype(np.complex64)
    x1 = (rng.standard_normal(grid.N_BINS) + 1j * rng.standard_normal(grid.N_BINS)).astype(np.complex64)
    written = []
    cases = _bss_inputs(rng)
    for index, (track, cfg) in enumerate(cases):
        path = root / "bss" / f"case_{index:03d}.gold"
        write_gold(path, bss_case(x0, x1, track, cfg))
        written.append(path)
    track, cfg = cases[3]
    negative = bss_case(x0, x1, track, cfg)
    broadside = bss_case(x0, x1, track, replace(cfg, mode=bss.MODE_FIXED))
    for name in ("gate", "number_gate", "number_deg"):
        negative[name] = broadside[name]
    path = root / "bss" / "case_neg_000.gold"
    write_gold(path, negative)
    written.append(path)
    track, cfg = cases[2]
    path = root / "bss" / "case_neg_001.gold"
    write_gold(path, bss_case(x0, x1, track, cfg, by_rank=True))
    written.append(path)
    track, cfg = cases[1]
    late = bss_case(x0, x1, track, cfg)
    late["back_gate"] = bss_case(x0, x1, track, cfg, back=1)["back_gate"]
    path = root / "bss" / "case_neg_002.gold"
    write_gold(path, late)
    written.append(path)
    track, cfg = cases[4]
    hasty = bss_case(x0, x1, track, replace(cfg, confirm=1))
    hasty["config"] = np.array([getattr(cfg, f) for f in BSS_FIELDS], dtype=np.float32)
    path = root / "bss" / "case_neg_003.gold"
    write_gold(path, hasty)
    written.append(path)
    track, cfg = cases[6]
    path = root / "bss" / "case_neg_004.gold"
    write_gold(path, bss_case(x0, x1, track, cfg, separator_type=_ForgetsOnHops))
    written.append(path)
    track, cfg = cases[7]
    endless = bss_case(x0, x1, track, replace(cfg, window_horizon_s=0.0))
    endless["config"] = np.array([getattr(cfg, f) for f in BSS_FIELDS], dtype=np.float32)
    path = root / "bss" / "case_neg_005.gold"
    write_gold(path, endless)
    written.append(path)
    track, cfg = cases[8]
    eager = bss_case(x0, x1, track, replace(cfg, learn_run_s=0.0))
    eager["config"] = np.array([getattr(cfg, f) for f in BSS_FIELDS], dtype=np.float32)
    path = root / "bss" / "case_neg_006.gold"
    write_gold(path, eager)
    written.append(path)
    return written


def pitch_config() -> pitch.PitchConfig:
    """The pitch settings the models read, from the features config (KEHOACH 3.11)."""
    return pitch.PitchConfig(**listen.KALDI_PITCH)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", type=Path, default=GOLDEN_ROOT)
    args = parser.parse_args()
    emitted = emit_stft(args.out) + emit_mel(args.out) + emit_spk_fbank(args.out) + emit_swift_front(args.out)
    emitted += emit_swift_dims(args.out) + emit_silero_front(args.out)
    emitted += emit_chain(args.out) + emit_chain_modules(args.out) + emit_chain_bss(args.out)
    emitted += emit_chain_aec(args.out)
    emitted += emit_hpf(args.out) + emit_balance(args.out) + emit_vad(args.out) + emit_agc(args.out)
    emitted += emit_doa(args.out) + emit_gsc(args.out) + emit_aec(args.out) + emit_bss(args.out)
    emitted += emit_pitch(args.out, pitch_config())
    for path in emitted + emit_ns_omlsa(args.out):
        print(path.relative_to(args.out) if path.is_relative_to(args.out) else path)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
