"""Marks and capitals put back on the words an asr heard (KEHOACH 3.21): the exported net on the CPU, and the rules the
shown text keeps whatever the net says."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Iterator
from pathlib import Path

import numpy as np

from srpipe.subtitle.tokens import WordPieces

META = "meta.json"
MODEL = "punct.onnx"
SENTENCE_ENDS = (".", "?")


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


def capital(word: str) -> str:
    return word[:1].upper() + word[1:]


def written(words: list[str], marks: list[str], cases: list[str]) -> list[str]:
    """The words as shown: each with its case and mark, the first word of every sentence a capital."""
    out, opens = [], True
    for word, mark, case in zip(words, marks, cases, strict=True):
        text = word.upper() if case == "upper" else capital(word) if case == "capital" or opens else word
        out.append(text + mark)
        opens = mark in SENTENCE_ENDS
    return out


class Punctuator:
    """The net of a folder punct-export wrote, checked against its sha256s, on threads CPU threads."""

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
        self.marks, self.cases = meta["marks"], meta["cases"]
        self.window, self.overlap, self.pieces_max = meta["window_words"], meta["overlap_words"], meta["pieces_max"]
        self.name = meta["run"]

    def labels(self, words: list[str]) -> tuple[list[str], list[str]]:
        """A mark and a case for every word, read as spans() lays the windows."""
        marks, cases = [], []
        for taken, keep in spans(len(words), self.window, self.overlap):
            window = words[taken]
            ids, firsts = self.pieces.window(window, self.pieces_max)
            row = np.asarray([ids], np.int64)
            mark_logits, case_logits = self.session.run(None, {"ids": row, "mask": np.ones_like(row)})
            m = [self.marks[int(i)] for i in mark_logits[0, firsts].argmax(-1)]
            c = [self.cases[int(i)] for i in case_logits[0, firsts].argmax(-1)]
            m += [""] * (len(window) - len(m))
            c += [self.cases[0]] * (len(window) - len(c))
            marks += m[keep]
            cases += c[keep]
        return marks, cases

    def restore(self, words: list[str]) -> list[str]:
        """The words as shown, marked and capitalised."""
        return written(words, *self.labels(words)) if words else []
