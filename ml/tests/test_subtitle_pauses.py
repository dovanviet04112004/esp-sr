"""Check word starts and ends are read off the sound, not off the recogniser's token times (KEHOACH 10.8)."""

from __future__ import annotations

import numpy as np

from srpipe.generated.subtitle import PAUSE_MS
from srpipe.subtitle import pauses

FS = 16000
TOLERANCE_MS = 30


def recording(words_s: list[tuple[float, float]], end_s: float, floor_dbfs: float = -55.0) -> np.ndarray:
    """Tone bursts at -20 dBFS over each span of words_s, on white noise at floor_dbfs."""
    rng = np.random.default_rng(5)
    t = np.arange(round(end_s * FS)) / FS
    x = 10 ** (floor_dbfs / 20) * rng.standard_normal(len(t))
    for start, stop in words_s:
        on = (t >= start) & (t < stop)
        x[on] += 0.1 * np.sqrt(2) * np.sin(2 * np.pi * 220 * t[on])
    return x.astype(np.float32)


def test_a_pause_is_as_long_as_it_is_and_a_late_token_moves_back_to_its_sound() -> None:
    said = [(0.30, 0.62), (0.62, 0.95), (1.90, 2.30)]
    tokens = [0.34, 0.70, 1.96]  # each a little late, as a transducer emits
    spans = pauses.spans_ms(recording(said, 3.0), tokens, FS)
    assert abs(spans[0][0] - 300) <= TOLERANCE_MS
    assert abs(spans[1][1] - 950) <= TOLERANCE_MS, "the word ends where its sound does, not at the next token"
    assert abs(spans[2][0] - 1900) <= TOLERANCE_MS
    assert abs(spans[2][1] - 2300) <= TOLERANCE_MS, "the last word ends at its own silence"


def test_running_words_meet_where_the_next_token_says() -> None:
    spans = pauses.spans_ms(recording([(0.2, 1.4)], 2.0), [0.22, 0.60, 1.00], FS)
    assert spans[0][1] == spans[1][0] == 600
    assert spans[1][1] == spans[2][0] == 1000


def test_spans_ascend_and_never_overlap_on_dense_tokens() -> None:
    spans = pauses.spans_ms(recording([(0.1, 2.0)], 2.5), [0.10, 0.12, 0.13, 0.15, 0.90], FS)
    assert all(a < b for a, b in spans)
    assert all(spans[i][1] <= spans[i + 1][0] for i in range(len(spans) - 1))


def test_a_word_does_not_last_through_the_noise_until_the_next_one() -> None:
    spans = pauses.spans_ms(recording([(0.2, 9.0)], 9.5), [0.5, 8.7], FS)
    assert spans[0][1] - spans[0][0] <= 1000 * pauses.WORD_MAX_S
    assert spans[1][0] - spans[0][1] >= PAUSE_MS, "a cue does not hang over eight seconds of noise"


def test_a_recording_of_even_loudness_has_no_silence() -> None:
    x = np.full(FS, 0.1, np.float32) * np.sign(np.sin(2 * np.pi * 200 * np.arange(FS) / FS))
    assert not pauses.silent(pauses.levels_db(x, FS)).any()


def test_negative_control_token_times_alone_would_miss_the_pause() -> None:
    tokens = [0.34, 1.96]
    spans = pauses.spans_ms(recording([(0.30, 0.95), (1.90, 2.30)], 3.0), tokens, FS)
    by_tokens = round((tokens[1] - tokens[1]) * 1000)  # a word that ends where the next one starts
    assert by_tokens < PAUSE_MS <= spans[1][0] - spans[0][1]


def test_no_words_no_spans() -> None:
    assert pauses.spans_ms(np.zeros(FS, np.float32), [], FS) == []
