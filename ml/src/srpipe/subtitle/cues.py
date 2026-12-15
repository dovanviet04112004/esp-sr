"""Timed words, marked and capitalised, into the cues a professional subtitler would show (KEHOACH 10.8).

The split is the cheapest one of the whole recording, found by dynamic programming over contracts/subtitle.yaml: each
cue pays for its length, reading speed, time on screen and line break, each cut for where it falls. A silence of
PAUSE_MS always cuts.
"""

from __future__ import annotations

from dataclasses import dataclass, replace

from srpipe.generated import subtitle as rules

NBSP = "\u00a0"  # joins a name or a compound: no line breaks there
ELLIPSIS = "…"
SENTENCE_MARKS = ".?!"
MARKS = SENTENCE_MARKS + ",:;" + ELLIPSIS
CLOSERS = "\"'\u201d\u2019)]"
OPENERS = "\"'\u201c\u2018(["
CHARS_MAX = rules.LINE_CHARS * rules.LINE_COUNT
IMPOSSIBLE = float("inf")
OVERSIZED = 100.0  # a lone word past the limits still shows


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


def mark_of(text: str) -> str:
    """The mark a shown word ends in, or ""."""
    bare = text.rstrip(CLOSERS)
    return bare[-1] if bare and bare[-1] in MARKS else ""


def core_of(text: str) -> str:
    """A shown word without its marks and quotes, in lower case: how words.* and the compounds spell it."""
    return text.strip(MARKS + CLOSERS + OPENERS).lower()


class Splitter:
    """Cues of recordings, given the compounds a break must not divide: pairs of lower-case words."""

    def __init__(self, compounds: frozenset[tuple[str, str]] = frozenset()) -> None:
        self.compounds = compounds

    def cues(self, words: list[Word]) -> tuple[list[Word], list[Cue]]:
        """The words as finally shown, an unfinished sentence at a long silence ending in …, and their cues in order."""
        if not words:
            return [], []
        shown = self._finished(words)
        return shown, _Recording(shown, self.compounds).split()

    def _finished(self, words: list[Word]) -> list[Word]:
        out = []
        for i, word in enumerate(words):
            mark = mark_of(word.text)
            if i + 1 == len(words) and not mark:
                word = replace(word, text=word.text + ".")
            elif i + 1 < len(words) and not mark and words[i + 1].start_ms - word.end_ms >= rules.PAUSE_MS:
                word = replace(word, text=word.text + ELLIPSIS)
            out.append(word)
        return out


class _Recording:
    def __init__(self, words: list[Word], compounds: frozenset[tuple[str, str]]) -> None:
        self.words, self.n = words, len(words)
        self.marks = [mark_of(w.text) for w in words]
        self.cores = [core_of(w.text) for w in words]
        self.upper = [w.text.lstrip(OPENERS)[:1].isupper() for w in words]
        self.ends = [m in SENTENCE_MARKS and m != "" for m in self.marks]
        self.gaps = [words[i + 1].start_ms - words[i].end_ms for i in range(self.n - 1)] + [rules.CUE_HOLD_MS]
        self.forced = [gap >= rules.PAUSE_MS for gap in self.gaps]
        self.forced[-1] = False
        # A name runs on over words that start with a capital; the one after a sentence's end starts afresh.
        pairs = zip(self.cores, self.cores[1:], strict=False)
        self.glued = [
            not self.marks[i] and ((self.upper[i] and self.upper[i + 1]) or pair in compounds)
            for i, pair in enumerate(pairs)
        ]
        # chars[j] - chars[i] - 1 is the length of words i to j - 1 joined by single spaces.
        self.chars = [0]
        for w in words:
            self.chars.append(self.chars[-1] + len(w.text) + 1)

    def length(self, first: int, last: int) -> int:
        return self.chars[last + 1] - self.chars[first] - 1

    def cut_cost(self, i: int) -> float:
        """What ending a cue after word i costs: 0 after a sentence, most inside a name or a compound."""
        return self.break_cost(i) + self.bond_cost(i)

    def bond_cost(self, i: int) -> float:
        """What dividing word i from the next costs when they belong together and no mark stands between them."""
        if self.marks[i] or i + 1 >= self.n:
            return 0.0
        bound = self.cores[i] in rules.WORDS_BIND_NEXT or self.cores[i + 1] in rules.WORDS_BIND_PREV
        return rules.COST["bond"] if self.glued[i] or bound else 0.0

    def break_cost(self, i: int) -> float:
        """What stopping after word i costs by its mark, its silence and the word after it."""
        cost, mark = rules.COST, self.marks[i]
        if self.ends[i] or mark == ELLIPSIS:
            base = 0.0
        elif mark == ",":
            base = cost["comma"]
        elif mark in (":", ";"):
            base = cost["colon"]
        else:
            base = cost["none"]
        base -= cost["pause"] * min(1.0, max(0, self.gaps[i]) / rules.PAUSE_MS)
        if i + 1 < self.n and self.cores[i + 1] in rules.WORDS_BEFORE:
            base -= cost["before"]
        return max(0.0, base)

    def line_break(self, first: int, last: int) -> tuple[float, int | None] | None:
        """The cheapest way to lay the cue out: its cost and the word its first line ends on, None for one line; None
        when it fits no layout."""
        if self.length(first, last) <= rules.LINE_CHARS:
            return 0.0, None
        if self.length(first, last) > CHARS_MAX:
            return None
        cost, best = rules.COST, None
        for k in range(first, last):
            top, bottom = self.length(first, k), self.length(k + 1, last)
            if top > rules.LINE_CHARS or bottom > rules.LINE_CHARS:
                continue
            paid = cost["line"] * self.break_cost(k) + self.bond_cost(k)
            paid += cost["top_longer"] * max(0, top - bottom) + cost["top_shorter"] * max(0, bottom - top)
            if k - first + 1 <= rules.TOP_WORDS:
                paid += cost["top_thin"]
            if best is None or paid < best[0]:
                best = (paid, k)
        return best

    def cue_cost(self, first: int, last: int) -> float:
        """What showing words first to last as one cue costs, without the cut after it."""
        layout = self.line_break(first, last)
        speech = self.words[last].end_ms - self.words[first].start_ms
        if layout is None or speech > rules.CUE_MAX_MS:
            return IMPOSSIBLE if last > first else OVERSIZED
        cost, chars = rules.COST, self.length(first, last)
        shown = speech + min(rules.CUE_HOLD_MS, max(0, self.gaps[last]))
        paid = cost["cue"] + layout[0] + cost["through"] * sum(self.ends[first:last])
        paid += cost["fast"] * max(0.0, 1000.0 * chars / max(shown, 1) - rules.CUE_CHARS_PER_S)
        if shown < rules.CUE_MIN_MS:
            paid += cost["short"]
        opens = first == 0 or self.ends[first - 1]
        if chars < rules.CRUMB_CHARS and not (opens or self.ends[last]):
            paid += cost["crumb"]
        return paid

    def split(self) -> list[Cue]:
        best, back = [0.0] + [IMPOSSIBLE] * self.n, [0] * (self.n + 1)
        for end in range(1, self.n + 1):
            for first in range(end - 1, -1, -1):
                # A forced silence inside the cue, or text past two full lines, only worsens further back.
                if first < end - 1 and (self.forced[first] or self.length(first, end - 1) > CHARS_MAX):
                    break
                paid = best[first] + self.cue_cost(first, end - 1)
                if end < self.n and not self.forced[end - 1]:
                    paid += self.cut_cost(end - 1)
                if paid < best[end]:
                    best[end], back[end] = paid, first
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
