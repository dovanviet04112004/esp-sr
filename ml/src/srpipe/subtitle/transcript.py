"""What a recogniser heard, as subtitles (KEHOACH 10.8): words timed on the sound, stretches no one said left out, marks
and capitals put back over the whole recording, numbers in figures, and the cues cut."""

from __future__ import annotations

from collections.abc import Callable
from itertools import pairwise

import numpy as np

from srpipe.generated import subtitle as rules
from srpipe.subtitle import numbers, pauses
from srpipe.subtitle.cues import Cue, Splitter, Word

# Speech reads at most ~5 words a second here, made-up sentences from 10.6 (measurements/tts_engines.md 8).
WORDS_PER_S_MAX = 8.0
RATE_WORDS_MIN = 3  # a lone word may sit on a short span and be real

Restore = Callable[[list[str], list[int]], tuple[list[str], list[float]]]


def stretches(spans: list[tuple[int, int]]) -> list[tuple[int, int]]:
    """First and last word of each stretch of speech: words with no silence of PAUSE_MS between them."""
    out, first = [], 0
    for k in range(1, len(spans) + 1):
        if k == len(spans) or spans[k][0] - spans[k - 1][1] >= rules.PAUSE_MS:
            out.append((first, k - 1))
            first = k
    return out


def said(words: list[str], spans: list[tuple[int, int]], fillers: frozenset[str]) -> list[int]:
    """Which words someone said: not a stretch of fillers alone, which is what a model hears in silence, nor one
    faster than speech, which is a sentence the model made up."""
    kept = []
    for first, last in stretches(spans):
        span_s = (spans[last][1] - spans[first][0]) / 1000.0
        count = last - first + 1
        if all(word in fillers for word in words[first : last + 1]):
            continue
        if count >= RATE_WORDS_MIN and count > WORDS_PER_S_MAX * span_s:
            continue
        kept += range(first, last + 1)
    return kept


def silences(spans: list[tuple[int, int]]) -> list[int]:
    """The silence after each word in ms; the recording's end counts as one that always cuts."""
    inner = [max(0, after[0] - word[1]) for word, after in pairwise(spans)]
    return [*inner, rules.PAUSE_MS] if spans else []


def subtitled(
    heard: list[tuple[str, float]],
    audio: np.ndarray,
    fs_hz: int,
    restore: Restore,
    splitter: Splitter,
    fillers: frozenset[str],
) -> tuple[list[Word], list[Cue], int]:
    """The words as shown with their times, their cues, and how many heard words no one said.

    heard: lower-case words with the start of each one's first token in seconds, ascending; audio: mono floats at
    fs_hz; restore: srpipe.subtitle.punct.Punctuator.restore; fillers: words that alone are what silence sounds like.
    """
    words, spans = [word for word, _ in heard], pauses.spans_ms(audio, [at for _, at in heard], fs_hz)
    kept = said(words, spans, fillers)
    spans = [spans[k] for k in kept]
    shown, drawn = restore([words[k] for k in kept], silences(spans))
    final, cues = splitter.cues(
        *numbers.shown([Word(text, *span) for text, span in zip(shown, spans, strict=True)], drawn)
    )
    return final, cues, len(words) - len(kept)
