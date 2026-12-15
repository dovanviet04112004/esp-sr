"""Marks, capitals and cue ends of the web's subtitles (KEHOACH 3.21): the labels, the config, the metrics."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from srpipe.core.config import ML_ROOT

CONFIG = ML_ROOT / "configs" / "models" / "punct.yaml"
BRANCH = "punct"
MARKS = ("", ",", ".", ":", "?")  # what follows a word
CASES = ("lower", "capital", "upper")  # how a word is written
ENDS = (2, 4)  # the MARKS that end a sentence
UNKNOWN = -100  # a label nobody wrote: neither learned nor scored


def closed(marks: list[int]) -> list[int]:
    """Marks as the service shows them: a recording ends with a full stop where the net says nothing
    (srpipe.subtitle.cues.finished)."""
    return [*marks[:-1], marks[-1] or MARKS.index(".")] if marks else []


@dataclass
class Counts:
    hits: int = 0
    false: int = 0
    missed: int = 0

    def add(self, want: bool, got: bool) -> None:
        self.hits += want and got
        self.false += got and not want
        self.missed += want and not got

    def f1(self) -> float:
        return 2 * self.hits / (2 * self.hits + self.false + self.missed) if self.hits else 0.0

    def figures(self) -> dict:
        found, asked = self.hits + self.false, self.hits + self.missed
        return {
            "precision": round(self.hits / found, 4) if found else 0.0,
            "recall": round(self.hits / asked, 4) if asked else 0.0,
            "f1": round(self.f1(), 4),
            "support": asked,
        }


class Score:
    """F1 of where sentences end, of each mark, and of names: capitals inside a sentence, where no rule puts them."""

    def __init__(self) -> None:
        self.by = {name: Counts() for name in ("sentence_end", "comma", "period", "colon", "question", "name")}

    def add(self, marks: list[int], cases: list[int], said_marks: list[int], said_cases: list[int]) -> None:
        """One passage's truth and answer, a label a word; a passage opens a sentence."""
        opens, said_opens = True, True
        for want, case, got, got_case in zip(marks, cases, said_marks, said_cases, strict=True):
            if want != UNKNOWN:
                self.by["sentence_end"].add(want in ENDS, got in ENDS)
                for name, mark in (("comma", 1), ("period", 2), ("colon", 3), ("question", 4)):
                    self.by[name].add(want == mark, got == mark)
            if not opens:
                self.by["name"].add(case > 0, got_case > 0 and not said_opens)
            opens, said_opens = want in ENDS or want == UNKNOWN, got in ENDS

    def value(self) -> float:
        """The one number a run is chosen by: the mean F1 of sentence ends, commas, question marks and names."""
        return sum(self.by[k].f1() for k in ("sentence_end", "comma", "question", "name")) / 4

    def figures(self) -> dict:
        return {"value": round(self.value(), 4)} | {name: counts.figures() for name, counts in self.by.items()}


def cache_dir(paths: dict) -> Path:
    return paths["cache"] / "punct"
