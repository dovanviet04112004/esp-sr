"""Marks, capitals and cue ends read off the words an asr heard (KEHOACH 3.21): the exported net on the CPU, what the
silences say beside it, and the rules the shown text keeps whatever the net says."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from srpipe.subtitle.cues import Curve, Habits, on
from srpipe.subtitle.tokens import WordPieces

META = "meta.json"
MODEL = "punct.onnx"
COMPOUNDS = "compounds.txt"
SENTENCE_ENDS = (".", "?")
UNREAD = -99.0  # says a plain word of one past a window's pieces


@dataclass(frozen=True)
class Reading:
    """What the net says of every word: a score for each mark and each case, and the log-odds that a person ends a cue
    after it."""

    marks: np.ndarray  # (words, marks)
    cases: np.ndarray  # (words, cases)
    cuts: np.ndarray  # (words,)


def spans(count: int, window: int, overlap: int) -> Iterator[tuple[slice, slice]]:
    """Each window of a text of count words and the part of its answer to keep: windows share overlap words, and a word
    is kept from the window where it stands furthest from an edge, so every word is read once with words around it."""
    half, at = overlap // 2, 0
    while True:
        last = at + window >= count
        yield slice(at, at + window), slice(0 if at == 0 else half, None if last else window - half)
        if last:
            return
        at += window - 2 * half


def read(
    words: list[str], pieces: WordPieces, model: dict, run: Callable[[list[int]], tuple[np.ndarray, ...]]
) -> Reading:
    """The net over a text of at least one word; run answers the piece ids of one window with the marks, cases and cuts
    of every piece, model holds window_words, overlap_words and pieces_max."""
    kept = []
    for taken, keep in spans(len(words), model["window_words"], model["overlap_words"]):
        window = words[taken]
        ids, firsts = pieces.window(window, model["pieces_max"])
        marks, cases, cuts = (np.asarray(out, np.float32)[firsts] for out in run(ids))
        short = len(window) - len(firsts)
        if short:
            plain = [np.full((short, x.shape[1]), UNREAD, np.float32) for x in (marks, cases)]
            for rows in plain:
                rows[:, 0] = 0.0
            marks, cases = np.concatenate([marks, plain[0]]), np.concatenate([cases, plain[1]])
            cuts = np.concatenate([cuts, np.full(short, UNREAD, np.float32)])
        kept.append((marks[keep], cases[keep], cuts[keep]))
    return Reading(*(np.concatenate(x) for x in zip(*kept, strict=True)))


def with_silence(marks: np.ndarray, silences_ms: list[int], said: dict[str, Curve], names: list[str]) -> np.ndarray:
    """Mark scores with what the silence after each word adds to every mark."""
    out = marks.copy()
    for column, name in enumerate(names):
        if curve := said.get(name):
            out[:, column] += [on(curve, ms) for ms in silences_ms]
    return out


def capital(word: str) -> str:
    return word[:1].upper() + word[1:]


def ran_on(cases: list[str], alone: list[str], marks: list[str]) -> list[str]:
    """The cases, lower again for a word the text alone saw a sentence open with and the silences did not: alone are the
    marks of the text, marks the final ones. Two capitals in a row are a name, and stay."""
    out = list(cases)
    for k in range(1, len(cases)):
        opened = alone[k - 1] in SENTENCE_ENDS and marks[k - 1] not in SENTENCE_ENDS
        if opened and cases[k] == "capital" and cases[k + 1 : k + 2] != ["capital"]:
            out[k] = "lower"
    return out


def written(words: list[str], marks: list[str], cases: list[str]) -> list[str]:
    """The words as shown: each with its case and mark, the first word of every sentence a capital."""
    out, opens = [], True
    for word, mark, case in zip(words, marks, cases, strict=True):
        text = word.upper() if case == "upper" else capital(word) if case == "capital" or opens else word
        out.append(text + mark)
        opens = mark in SENTENCE_ENDS
    return out


class Punctuator:
    """The net of a folder punct-export wrote, checked against its sha256s, on threads CPU threads, with the habits and
    the compounds its cues are cut by."""

    def __init__(self, folder: Path, threads: int) -> None:
        import onnxruntime

        meta = json.loads((folder / META).read_text(encoding="utf-8"))
        for name, digest in meta["sha256"].items():
            if hashlib.sha256((folder / name).read_bytes()).hexdigest() != digest:
                raise ValueError(f"{folder / name} differs from its {META}")
        options = onnxruntime.SessionOptions()
        options.intra_op_num_threads = threads
        self.session = onnxruntime.InferenceSession(str(folder / MODEL), options, providers=["CPUExecutionProvider"])
        self.pieces = WordPieces(folder / "vocab.txt")
        self.marks, self.cases, self.model = meta["marks"], meta["cases"], meta["model"]
        self.silence: dict[str, Curve] = {mark: tuple(map(tuple, curve)) for mark, curve in meta["silence"].items()}
        self.habits = Habits.of(meta["habits"])
        pairs = (line.split() for line in (folder / COMPOUNDS).read_text(encoding="utf-8").splitlines())
        self.compounds = frozenset((a, b) for a, b in pairs)
        self.name = meta["run"]

    def read(self, words: list[str]) -> Reading:
        def run(ids: list[int]) -> tuple[np.ndarray, ...]:
            row = np.asarray([ids], np.int64)
            return tuple(out[0] for out in self.session.run(None, {"ids": row, "mask": np.ones_like(row)}))

        return read(words, self.pieces, self.model, run)

    def restore(self, words: list[str], silences_ms: list[int]) -> tuple[list[str], list[float]]:
        """The words as shown, and the net's log-odds that a person ends a cue after each; silences_ms[i] follows word
        i in the recording."""
        if not words:
            return [], []
        said = self.read(words)
        heard = with_silence(said.marks, silences_ms, self.silence, self.marks)
        alone, marks = ([self.marks[k] for k in scores.argmax(-1)] for scores in (said.marks, heard))
        cases = [self.cases[k] for k in said.cases.argmax(-1)]
        return written(words, marks, ran_on(cases, alone, marks)), said.cuts.tolist()
