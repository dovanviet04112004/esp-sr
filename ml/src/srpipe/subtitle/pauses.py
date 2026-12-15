"""When each heard word starts and ends, read off the sound itself (KEHOACH 10.8).

The recogniser times a word's first token alone, a little after the sound starts. The silence before that token is
found on the level of the recording, so a word ends where its sound does and a pause is as long as it is.
"""

from __future__ import annotations

import numpy as np

FRAME_S = 0.01
QUIET_PERCENTILE, LOUD_PERCENTILE = 10.0, 95.0
SILENT_SHARE = 0.3  # of the way up from the quiet level to the loud one, in dB
SILENT_MIN_DB = 6.0  # above the quiet level, under the loud one
LATE_S = 0.2  # a token may come this long after its word's sound starts
SILENCE_MIN_S = 0.06  # shorter dips are consonants, not pauses
WORD_MIN_S = 0.06
WORD_MAX_S = 1.0  # past it a sound is the room's, not the word's


def levels_db(audio: np.ndarray, fs_hz: int) -> np.ndarray:
    """RMS level of each FRAME_S frame of mono float audio, in dBFS, smoothed over three frames."""
    size = round(FRAME_S * fs_hz)
    n = len(audio) // size
    if n == 0:
        return np.full(1, -120.0)
    power = np.mean(audio[: n * size].reshape(n, size).astype(np.float64) ** 2, axis=1)
    padded = np.pad(power, 1, mode="edge")
    return 10.0 * np.log10(np.maximum((padded[:-2] + padded[1:-1] + padded[2:]) / 3.0, 1e-12))


def silent(db: np.ndarray) -> np.ndarray:
    """Which frames are silence: under a level set between the recording's quiet and loud ones, and always well under
    the loud one, so a recording of even loudness has none."""
    quiet, loud = np.percentile(db, QUIET_PERCENTILE), np.percentile(db, LOUD_PERCENTILE)
    return db < min(quiet + max(SILENT_MIN_DB, SILENT_SHARE * (loud - quiet)), loud - SILENT_MIN_DB)


def spans_ms(audio: np.ndarray, starts_s: list[float], fs_hz: int) -> list[tuple[int, int]]:
    """Start and end of each word in ms from the starts of its first tokens, ascending: a start moves back to where its
    sound begins, an end to where the silence before the next word does, or to the next start when there is none; no
    word lasts past WORD_MAX_S."""
    if not starts_s:
        return []
    still = silent(levels_db(audio, fs_hz))
    late, least, longest = (round(s / FRAME_S) for s in (LATE_S, SILENCE_MIN_S, WORD_MAX_S))
    starts, ends = [], []
    for k, at in enumerate(starts_s):
        frame = min(int(at / FRAME_S), len(still) - 1)
        onset = frame
        while still[onset] and onset < min(frame + late, len(still) - 1):
            onset += 1
        while onset > max(0, frame - late) and not still[onset - 1]:
            onset -= 1
        calm = onset
        while calm > 0 and still[calm - 1]:
            calm -= 1
        if onset - calm < least:
            # No silence leads into it: the words run together, and meet where the token says.
            onset = calm = frame
        start = max(onset, starts[-1] + 1 if starts else 0)
        if k > 0:
            ends.append(min(max(calm, starts[-1] + round(WORD_MIN_S / FRAME_S)), starts[-1] + longest, start))
        starts.append(start)
    last = min(starts[-1] + longest, len(still))
    stop = starts[-1] + round(WORD_MIN_S / FRAME_S)
    while stop < last and not (still[stop : stop + least].all() and len(still[stop : stop + least]) == least):
        stop += 1
    ends.append(stop)
    return [
        (round(a * FRAME_S * 1000), round(max(b, a + 1) * FRAME_S * 1000)) for a, b in zip(starts, ends, strict=True)
    ]
