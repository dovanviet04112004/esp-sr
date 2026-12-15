"""Check a recogniser's words become subtitles: nothing made up, every word shown once and in time (KEHOACH 10.8)."""

from __future__ import annotations

from itertools import pairwise

import numpy as np

from srpipe.generated.subtitle import PAUSE_MS
from srpipe.subtitle.cues import NBSP, Habits, Splitter
from srpipe.subtitle.transcript import silences, subtitled

FS = 16000
FILLERS = frozenset({"ừ", "à", "ờ"})
HABITS = Habits(chars=((0, -3.0), (42, 0.0)))


def restore(words: list[str], silences_ms: list[int]) -> tuple[list[str], list[float]]:
    """A stand-in for the net: a full stop at the end, the first word a capital, no word for any cut."""
    assert len(silences_ms) == len(words)
    shown = [w.capitalize() if k == 0 else w + "." if k == len(words) - 1 else w for k, w in enumerate(words)]
    return shown, [0.0] * len(words)


def recording(heard: list[tuple[str, float]], length_s: float, word_s: float = 0.25) -> np.ndarray:
    t = np.arange(round(length_s * FS)) / FS
    x = 10 ** (-55 / 20) * np.random.default_rng(2).standard_normal(len(t))
    for _, at in heard:
        on = (t >= at) & (t < at + word_s)
        x[on] += 0.1 * np.sin(2 * np.pi * 200 * t[on])
    return x.astype(np.float32)


def paced(text: str, start_s: float, step_s: float = 0.30) -> list[tuple[str, float]]:
    return [(w, start_s + k * step_s) for k, w in enumerate(text.split())]


def test_words_cues_and_times_agree_and_nothing_is_lost() -> None:
    heard = paced("nay trời nắng ruộng khô nứt nẻ hết cả mình phải bơm nước ngay chiều nay", 0.5)
    words, cues, dropped = subtitled(heard, recording(heard, 6.0), FS, restore, Splitter(HABITS), FILLERS)
    assert dropped == 0 and len(words) == len(heard)
    assert " ".join(w.text for w in words) == " ".join(c.text for c in cues).replace("\n", " ").replace(NBSP, " ")
    assert all(a.end_ms <= b.start_ms for a, b in pairwise(words))
    assert abs(words[0].start_ms - 500) <= 30


def test_a_number_said_is_one_word_in_figures_for_as_long_as_it_takes_to_say() -> None:
    heard = paced("nay trời nóng ba mươi lăm độ rồi", 0.5)
    words, cues, dropped = subtitled(heard, recording(heard, 4.0), FS, restore, Splitter(HABITS), FILLERS)
    assert [w.text for w in words] == ["Nay", "trời", "nóng", "35", "độ", "rồi."] and dropped == 0
    assert words[3].end_ms - words[3].start_ms > 700 and "35 độ" in cues[0].text


def test_fillers_alone_and_sentences_faster_than_speech_are_left_out() -> None:
    made_up = [
        (w, 4.0 + 0.05 * k) for k, w in enumerate(["xin", "chào", "quý", "vị", "và", "các", "bạn", "thân", "mến"])
    ]
    heard = [*paced("nay ruộng khô quá", 0.5), ("ừ", 2.5), ("ừ", 2.8), *made_up]
    words, _, dropped = subtitled(heard, recording(heard, 6.0), FS, restore, Splitter(HABITS), FILLERS)
    assert [w.text for w in words] == ["Nay", "ruộng", "khô", "quá."]
    assert dropped == 2 + len(made_up)


def test_a_filler_inside_speech_stays() -> None:
    heard = paced("nay thì ừ ruộng khô", 0.5)
    words, _, dropped = subtitled(heard, recording(heard, 3.0), FS, restore, Splitter(HABITS), FILLERS)
    assert dropped == 0 and len(words) == 5


def test_a_long_silence_ends_a_cue_where_the_sound_shows_it() -> None:
    heard = [*paced("cái cây này", 0.3), *paced("nó vàng lá", 0.3 + 3 * 0.30 + PAUSE_MS / 1000 + 0.2)]
    _, cues, _ = subtitled(heard, recording(heard, 4.0), FS, restore, Splitter(HABITS), FILLERS)
    assert len(cues) == 2 and cues[0].text.endswith("…")


def test_silence_alone_is_an_empty_transcript() -> None:
    audio = recording([], 3.0)
    assert subtitled([("à", 1.0)], audio, FS, restore, Splitter(HABITS), FILLERS)[0] == []
    assert subtitled([], audio, FS, restore, Splitter(HABITS), FILLERS) == ([], [], 0)


def test_the_silence_after_a_word_is_measured_and_the_recording_s_end_counts_as_a_long_one() -> None:
    assert silences([(0, 200), (260, 400), (400, 500)]) == [60, 0, PAUSE_MS]
    assert silences([]) == []
