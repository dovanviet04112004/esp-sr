"""What one take of a line tells from its waveform: where it pauses, how fast it reads, how it differs from the others.

Pure numpy, so the thresholds of speech.yaml are tried on synthetic sound without a GPU (KEHOACH 10.17).
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from itertools import pairwise

import numpy as np

FRAME_S = 0.01
WORD = re.compile(r"[^\s,.?!]+")
MARKED_WORD = re.compile(r"([^\s,.?!]+)\s*([,.?!]?)")
FULL_SCALE = 0.999
F0_HZ = (120.0, 420.0)
F0_WINDOW_S = 0.04
VOICED = 0.5  # a window's autocorrelation peak under this is not a vowel
BANDS = 24
BAND_HZ = (80.0, 7600.0)
SPECTRUM_S = 0.032
LENGTH_WEIGHT = 0.1  # ten frames weigh as a semitone or a dB does
TINY = 1e-12


@dataclass(frozen=True)
class Gap:
    """One silence inside a take, and how many syllables an even reader would have said before it."""

    seconds: float
    after: float


def syllables(line: str) -> int:
    return len(WORD.findall(line))


def marks_inside(line: str) -> list[int]:
    """How many syllables come before each mark that another word follows."""
    words = MARKED_WORD.findall(line)
    return [at + 1 for at, (_, mark) in enumerate(words[:-1]) if mark]


def frames_db(audio: np.ndarray, rate_hz: int) -> np.ndarray:
    """Level of every 10 ms, in dB under the loudest."""
    size = int(rate_hz * FRAME_S)
    count = len(audio) // size
    power = np.mean(audio[: count * size].reshape(count, size).astype(np.float64) ** 2, axis=1)
    return 10 * np.log10(power / max(power.max(initial=0.0), TINY) + TINY)


def spoken_frames(audio: np.ndarray, rate_hz: int, quiet_db: float) -> np.ndarray:
    """Whether each 10 ms between the first and the last sound is sound; empty for a silent take."""
    loud = frames_db(audio, rate_hz) > quiet_db
    at = np.flatnonzero(loud)
    return loud[at[0] : at[-1] + 1] if len(at) else loud[:0]


def gaps(audio: np.ndarray, rate_hz: int, line: str, quiet_db: float, shortest_s: float) -> list[Gap]:
    """The silences of at least shortest_s inside a take, placed by the share of its sound that came before."""
    loud = spoken_frames(audio, rate_hz, quiet_db)
    total, count = int(loud.sum()), syllables(line)
    edges = np.flatnonzero(np.diff(np.concatenate(([True], loud, [True])).astype(np.int8)))
    found = []
    for start, end in zip(edges[::2], edges[1::2], strict=True):
        seconds = float(end - start) * FRAME_S
        if seconds >= shortest_s:
            found.append(Gap(seconds, count * float(loud[:start].sum()) / max(total, 1)))
    return found


def f0_hz(audio: np.ndarray, rate_hz: int) -> float:
    """The middle pitch of a take's vowels; 0 when it has none."""
    size, step = int(F0_WINDOW_S * rate_hz), int(FRAME_S * rate_hz)
    lags = np.arange(int(rate_hz / F0_HZ[1]), int(rate_hz / F0_HZ[0]))
    found = []
    for at in range(0, len(audio) - size - int(lags[-1]), step):
        window = audio[at : at + size].astype(np.float64)
        window = window - window.mean()
        energy = float(window @ window)
        if energy < 1e-4 * size:
            continue
        shifted = np.stack([audio[at + lag : at + lag + size] for lag in lags]).astype(np.float64)
        shifted -= shifted.mean(axis=1, keepdims=True)
        score = shifted @ window / np.sqrt(energy * np.maximum((shifted**2).sum(axis=1), TINY))
        best = int(np.argmax(score))
        if score[best] > VOICED:
            found.append(rate_hz / int(lags[best]))
    return float(np.median(found)) if found else 0.0


def colour_db(audio: np.ndarray, rate_hz: int, quiet_db: float) -> np.ndarray:
    """The long-term spectrum of a take's sound over BANDS even steps of pitch, its mean taken off."""
    size = int(SPECTRUM_S * rate_hz)
    starts = range(0, max(len(audio) - size, 0) + 1, size // 2)
    window = np.hanning(size)
    blocks = np.stack([np.pad(audio[at : at + size], (0, max(0, size - len(audio)))) * window for at in starts])
    power = np.abs(np.fft.rfft(blocks, axis=1)) ** 2
    level = 10 * np.log10(power.sum(axis=1) + TINY)
    mean = power[level > level.max() + quiet_db].mean(axis=0)
    edges = np.geomspace(*BAND_HZ, BANDS + 1)
    bins = np.fft.rfftfreq(size, 1 / rate_hz)
    bands = [mean[(bins >= low) & (bins < high)] for low, high in pairwise(edges)]
    shape = 10 * np.log10(np.array([band.mean() if len(band) else np.nan for band in bands]) + TINY)
    return shape - np.nanmean(shape)


def nearest_first(takes: list[np.ndarray], rate_hz: int, quiet_db: float) -> list[int]:
    """The takes by how little each differs from the rest in pitch, colour and length, an odd one last."""
    pitch = 12 * np.log2(np.maximum([f0_hz(take, rate_hz) for take in takes], 1.0))
    colour = np.stack([colour_db(take, rate_hz, quiet_db) for take in takes])
    length = np.array([float(spoken_frames(take, rate_hz, quiet_db).sum()) for take in takes])
    apart = np.abs(pitch - np.median(pitch))
    apart += np.nanmean(np.abs(colour - np.median(colour, axis=0)), axis=1)
    apart += LENGTH_WEIGHT * np.abs(length - np.median(length))
    return [int(at) for at in np.argsort(apart, kind="stable")]


def fault(audio: np.ndarray, rate_hz: int, line: str, limits: dict) -> str | None:
    """Why a take is not worth anybody's ear, as a code; None for one that is."""
    if int((np.abs(audio) >= FULL_SCALE).sum()) >= limits["clipped_samples"]:
        return "CLIPPED"
    loud = spoken_frames(audio, rate_hz, limits["quiet_db"])
    if not loud.any():
        return "SILENT"
    found = gaps(audio, rate_hz, line, limits["quiet_db"], limits["pause_s"])
    meant = set()
    for mark in marks_inside(line):
        near = [at for at, gap in enumerate(found) if abs(gap.after - mark) <= limits["place_syllables"]]
        if not near:
            return "NO_PAUSE"
        meant.add(max(near, key=lambda at: found[at].seconds))
    if any(gap.seconds >= limits["stray_s"] for at, gap in enumerate(found) if at not in meant):
        return "STRAY_PAUSE"
    fastest, slowest = limits["syllable_s"]
    spoken_s = float(loud.sum()) * FRAME_S / syllables(line)
    return None if fastest <= spoken_s <= slowest else "PACE"


def shaped(audio: np.ndarray, rate_hz: int, shape: dict, quiet_db: float) -> np.ndarray:
    """The take cut to its sound plus the margins every clip has, faded at both ends and set to one loudness."""
    size = int(rate_hz * FRAME_S)
    loud = frames_db(audio, rate_hz) > quiet_db
    at = np.flatnonzero(loud)
    start, end = int(at[0]) * size, min(len(audio), (int(at[-1]) + 1) * size)
    lead, tail, ramp = (int(shape[key] * rate_hz) for key in ("lead_s", "tail_s", "fade_s"))
    padded = np.concatenate([np.zeros(lead), audio.astype(np.float64), np.zeros(tail)])
    clip = padded[start : end + lead + tail].copy()
    edge = 0.5 - 0.5 * np.cos(np.linspace(0.0, np.pi, ramp))
    clip[:ramp] *= edge
    clip[-ramp:] *= edge[::-1]
    frames = audio[: len(loud) * size].astype(np.float64).reshape(-1, size)
    level = np.sqrt(np.mean(frames[loud] ** 2) + TINY)
    peak = max(float(np.abs(clip).max()), TINY)
    gain = min(10 ** (shape["level_dbfs"] / 20) / level, 10 ** (shape["peak_dbfs"] / 20) / peak)
    return (clip * gain).astype(np.float32)
