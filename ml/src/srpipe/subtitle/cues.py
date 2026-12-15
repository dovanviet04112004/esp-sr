"""Timed words, marked and capitalised, into the cues a professional subtitler would show (KEHOACH 10.8).

Whether a cue ends after a word is a matter of odds: the net's reading of the text, the mark and the silence after the
word, and how long the cue has run (KEHOACH 3.21). The split is the likeliest one of the whole recording that keeps the
limits of contracts/subtitle.yaml, found by dynamic programming; a silence of PAUSE_MS always cuts.
"""

from __future__ import annotations

import math
from bisect import bisect_right
from dataclasses import dataclass, field, replace
from itertools import pairwise

from srpipe.generated import subtitle as rules

NBSP = "\u00a0"  # joins a name or a compound: no line breaks there
ELLIPSIS = "…"
SENTENCE_MARKS = ".?!"
MARKS = SENTENCE_MARKS + ",:;" + ELLIPSIS
CLOSERS = "\"'\u201d\u2019)]"
OPENERS = "\"'\u201c\u2018(["
CHARS_MAX = rules.LINE_CHARS * rules.LINE_COUNT
IMPOSSIBLE = float("inf")
FLASH = 30.0  # log-odds against a cue shown under CUE_MIN_MS

Curve = tuple[tuple[float, float], ...]  # (x, log-odds) points, x ascending, joined by lines


@dataclass(frozen=True)
class Word:
    """One word as it is shown, its mark and capitals on it, with when it is said."""

    text: str
    start_ms: int
    end_ms: int


@dataclass(frozen=True)
class Cue:
    """Words first to last, shown together: their text, "\\n" at the line break, NBSP inside names and compounds."""

    first: int
    last: int
    text: str


@dataclass(frozen=True)
class Habits:
    """How people end cues, fitted on theirs: what adds to the log-odds of a cut after a word."""

    net: float = 1.0  # of the net's own log-odds
    marks: dict[str, float] = field(default_factory=dict)  # by the mark the word ends in
    silence_ms: Curve = ()  # by the silence after it
    chars: Curve = ()  # by the characters shown since the cue opened
    speech_ms: Curve = ()  # by the time since the cue opened

    @classmethod
    def of(cls, plain: dict) -> Habits:
        """Habits from their JSON form."""
        curves = {name: tuple((float(x), float(y)) for x, y in plain[name]) for name in CURVES}
        return cls(net=float(plain["net"]), marks=dict(plain["marks"]), **curves)


CURVES = ("silence_ms", "chars", "speech_ms")


def on(curve: Curve, x: float) -> float:
    """The curve at x, level past its ends; 0 for a curve without points."""
    if not curve:
        return 0.0
    at = bisect_right(curve, x, key=lambda point: point[0])
    if at == 0 or at == len(curve):
        return curve[max(0, at - 1)][1]
    (x0, y0), (x1, y1) = curve[at - 1], curve[at]
    return y0 + (y1 - y0) * (x - x0) / (x1 - x0)


def surprise(odds: float) -> float:
    """-log of the probability with these log-odds."""
    return math.log1p(math.exp(-odds)) if odds > 0 else math.log1p(math.exp(odds)) - odds


def mark_of(text: str) -> str:
    """The mark a shown word ends in, or ""."""
    bare = text.rstrip(CLOSERS)
    return bare[-1] if bare and bare[-1] in MARKS else ""


def core_of(text: str) -> str:
    """A shown word without its marks and quotes, in lower case, as the compounds spell it."""
    return text.strip(MARKS + CLOSERS + OPENERS).lower()


def finished(words: list[Word]) -> list[Word]:
    """The words with … after one a long silence leaves without a mark, and a full stop where the recording ends, unless
    a question or … ends it."""
    out = []
    for word, after in pairwise(words):
        if not mark_of(word.text) and after.start_ms - word.end_ms >= rules.PAUSE_MS:
            word = replace(word, text=word.text + ELLIPSIS)
        out.append(word)
    for last in words[-1:]:
        ends = mark_of(last.text) in (*SENTENCE_MARKS, ELLIPSIS)
        out.append(last if ends else replace(last, text=last.text.rstrip(MARKS) + "."))
    return out


class Splitter:
    """Cues of recordings, by people's habits and the compounds no cut may divide: pairs of lower-case words."""

    def __init__(self, habits: Habits, compounds: frozenset[tuple[str, str]] = frozenset()) -> None:
        self.habits, self.compounds = habits, compounds

    def cues(self, words: list[Word], drawn: list[float]) -> tuple[list[Word], list[Cue]]:
        """The words as finally shown and their cues in order; drawn is the net's log-odds of a cut after each word."""
        shown = finished(words)
        return shown, _Recording(shown, drawn, self.habits, self.compounds).split() if shown else []


class _Recording:
    def __init__(
        self, words: list[Word], drawn: list[float], habits: Habits, compounds: frozenset[tuple[str, str]]
    ) -> None:
        self.words, self.n, self.habits = words, len(words), habits
        marks = [mark_of(w.text) for w in words]
        gaps = [max(0, after.start_ms - word.end_ms) for word, after in pairwise(words)]
        self.forced = [gap >= rules.PAUSE_MS for gap in gaps] + [True]
        self.held = [min(gap, rules.CUE_HOLD_MS) for gap in gaps] + [rules.CUE_HOLD_MS]
        self.odds = [
            habits.net * net + habits.marks.get(mark, 0.0) + on(habits.silence_ms, gap)
            for net, mark, gap in zip(drawn, marks, [*gaps, rules.PAUSE_MS], strict=True)
        ]
        # A name runs on over words that start with a capital; the one after a mark starts afresh.
        upper = [w.text.lstrip(OPENERS)[:1].isupper() for w in words]
        cores = [core_of(w.text) for w in words]
        self.glued = [
            not marks[i] and ((upper[i] and upper[i + 1]) or pair in compounds)
            for i, pair in enumerate(pairwise(cores))
        ] + [False]
        # chars[j] - chars[i] - 1 is the length of words i to j - 1 joined by single spaces.
        self.chars = [0]
        for w in words:
            self.chars.append(self.chars[-1] + len(w.text) + 1)

    def length(self, first: int, last: int) -> int:
        return self.chars[last + 1] - self.chars[first] - 1

    def bond(self, i: int) -> float:
        """What dividing word i from the next costs when they are one name or compound."""
        return rules.BOND if self.glued[i] else 0.0

    def line_break(self, first: int, last: int) -> tuple[float, int | None] | None:
        """The cheapest way to lay words first to last out: its cost and the word the first line ends on, None for one
        line; None when they fit no layout."""
        if self.length(first, last) <= rules.LINE_CHARS:
            return 0.0, None
        full, best = on(self.habits.chars, rules.LINE_CHARS), None
        for k in range(first, last):
            top, bottom = self.length(first, k), self.length(k + 1, last)
            if top > rules.LINE_CHARS or bottom > rules.LINE_CHARS:
                continue
            paid = rules.BREAK_SHARE * surprise(self.odds[k] + full) + self.bond(k)
            paid += rules.TOP_LONGER * max(0, top - bottom) + rules.TOP_SHORTER * max(0, bottom - top)
            if k - first + 1 <= rules.TOP_WORDS:
                paid += rules.TOP_THIN
            if best is None or paid < best[0]:
                best = (paid, k)
        return best

    def split(self) -> list[Cue]:
        best, back = [0.0] + [IMPOSSIBLE] * self.n, [0] * (self.n + 1)
        for first in range(self.n):
            opened, ran_on = self.words[first].start_ms, best[first]
            for last in range(first, self.n):
                speech = self.words[last].end_ms - opened
                layout = self.line_break(first, last)
                # Longer only fits worse; a lone word past the limits still shows.
                if last > first and (layout is None or speech > rules.CUE_MAX_MS):
                    break
                odds = self.odds[last] + on(self.habits.chars, self.length(first, last))
                odds += on(self.habits.speech_ms, speech)
                paid = ran_on + (layout[0] if layout else 0.0)
                if speech + self.held[last] < rules.CUE_MIN_MS:
                    paid += FLASH
                if not self.forced[last]:
                    paid += surprise(odds) + self.bond(last)
                if paid < best[last + 1]:
                    best[last + 1], back[last + 1] = paid, first
                if self.forced[last]:
                    break
                ran_on += surprise(-odds)
        cues, end = [], self.n
        while end > 0:
            cues.append(self._cue(back[end], end - 1))
            end = back[end]
        return cues[::-1]

    def _cue(self, first: int, last: int) -> Cue:
        layout = self.line_break(first, last)
        turn = layout[1] if layout else None
        text = self.words[first].text
        for i in range(first, last):
            text += "\n" if i == turn else NBSP if self.glued[i] else " "
            text += self.words[i + 1].text
        return Cue(first, last, text)
