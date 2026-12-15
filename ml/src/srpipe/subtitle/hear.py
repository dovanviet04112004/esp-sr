"""Words out of a recording by the asr service's recogniser (KEHOACH 10.8), timed where each one's first token falls.
The service and the fits of KEHOACH 3.21 hear with it alike; sherpa-onnx is loaded only where a recogniser is made."""

from __future__ import annotations

from itertools import pairwise
from pathlib import Path
from typing import TYPE_CHECKING

import numpy as np

if TYPE_CHECKING:
    import sherpa_onnx

FS_HZ = 16000
FEATURE_DIM = 80
WORD_START = "▁"  # a word's first BPE piece; results show a space
CUT_SEARCH_S = 3.0
QUIET_FRAME = FS_HZ // 10


def recogniser(folder: Path, threads: int, decoding: str, paths_max: int) -> sherpa_onnx.OfflineRecognizer:
    """The Zipformer transducer unpacked in folder, its three nets named as sherpa-onnx ships them."""
    import sherpa_onnx

    def net(name: str) -> str:
        found = sorted(folder.glob(f"{name}*.onnx"))
        if len(found) != 1:
            raise FileNotFoundError(f"{folder} holds {len(found)} files like {name}*.onnx, not one")
        return str(found[0])

    return sherpa_onnx.OfflineRecognizer.from_transducer(
        encoder=net("encoder"),
        decoder=net("decoder"),
        joiner=net("joiner"),
        tokens=str(folder / "tokens.txt"),
        num_threads=threads,
        sample_rate=FS_HZ,
        feature_dim=FEATURE_DIM,
        decoding_method=decoding,
        max_active_paths=paths_max,
    )


def cuts(audio: np.ndarray, chunk_s: float) -> list[int]:
    """Sample indices that split audio into chunks of at most chunk_s, each at the quietest 100 ms near its mark."""
    bounds, start, chunk = [0], 0, round(chunk_s * FS_HZ)
    while len(audio) - start > chunk:
        mark = start + chunk
        low = max(start + QUIET_FRAME, mark - round(CUT_SEARCH_S * FS_HZ))
        frames = range(low, mark - QUIET_FRAME + 1, QUIET_FRAME)
        quietest = min(frames, key=lambda at: float(np.mean(audio[at : at + QUIET_FRAME] ** 2)), default=mark)
        start = quietest + QUIET_FRAME // 2
        bounds.append(start)
    return [*bounds, len(audio)]


def words(recognizer: sherpa_onnx.OfflineRecognizer, audio: np.ndarray, chunk_s: float) -> list[tuple[str, float]]:
    """Every word the model hears in mono FS_HZ audio, lower case, with the start of its first token in seconds."""
    out: list[tuple[str, float]] = []
    for begin, end in pairwise(cuts(audio, chunk_s)):
        stream = recognizer.create_stream()
        stream.accept_waveform(FS_HZ, audio[begin:end])
        recognizer.decode_stream(stream)
        tokens, fresh = list(stream.result.tokens), True
        # A model without token times still gives its words, all at the chunk's start.
        times = [*stream.result.timestamps, *[0.0] * len(tokens)][: len(tokens)]
        for token, at in zip(tokens, times, strict=True):
            # <blk>, <unk> and their pieces are no speech.
            if "<" in token or ">" in token:
                fresh = True
                continue
            piece = token.replace(WORD_START, " ")
            starts_word = piece.startswith(" ")
            piece = piece.strip()
            if not piece:
                fresh = True
                continue
            if starts_word or fresh or not out:
                out.append((piece, begin / FS_HZ + float(at)))
            else:
                out[-1] = (out[-1][0] + piece, out[-1][1])
            fresh = False
    return [(word.lower(), at) for word, at in out]
