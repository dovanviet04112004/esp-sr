"""WordPiece pieces of lower-case words, as the punctuation net reads them (KEHOACH 3.21)."""

from __future__ import annotations

import unicodedata
from pathlib import Path

UNKNOWN = "[UNK]"
WORD_CHARS_MAX = 100  # a longer word is unknown, as BERT reads it


class WordPieces:
    """The greedy longest-match split of a BERT vocabulary; START is the piece the starting weights open a text with."""

    START = "$START"

    def __init__(self, vocab: Path | list[str]) -> None:
        listed = vocab if isinstance(vocab, list) else vocab.read_text(encoding="utf-8").split("\n")
        self.ids = {piece: i for i, piece in enumerate(listed) if piece}
        self.start = len(listed)
        self.size = self.start + 1

    def of(self, word: str) -> list[int]:
        """Piece ids of one word, NFC, its first piece first; one unknown piece when the vocabulary cannot spell it."""
        word = unicodedata.normalize("NFC", word)
        if len(word) > WORD_CHARS_MAX:
            return [self.ids[UNKNOWN]]
        out, at = [], 0
        while at < len(word):
            for stop in range(len(word), at, -1):
                piece = ("##" if at else "") + word[at:stop]
                if piece in self.ids:
                    out.append(self.ids[piece])
                    at = stop
                    break
            else:
                return [self.ids[UNKNOWN]]
        return out

    def window(self, words: list[str], pieces_max: int) -> tuple[list[int], list[int]]:
        """START and every word's pieces, with the place of each word's first piece; words past pieces_max are cut."""
        ids, firsts = [self.start], []
        for word in words:
            pieces = self.of(word)
            if len(ids) + len(pieces) > pieces_max:
                break
            firsts.append(len(ids))
            ids += pieces
        return ids, firsts
