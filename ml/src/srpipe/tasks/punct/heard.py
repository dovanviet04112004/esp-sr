"""Speech heard as the asr service hears it (KEHOACH 3.21): its words, the silence after each, and where a transcript
carries marks the mark after each word; what the fits of srpipe.tasks.punct.habits read.

python -m srpipe.tasks.punct.heard    (make punct-heard, with the service's sherpa-onnx beside the ml environment)
"""

from __future__ import annotations

import argparse
import io
import json
from collections.abc import Iterator
from dataclasses import dataclass
from difflib import SequenceMatcher
from pathlib import Path

import numpy as np
import pyarrow.parquet as pq
import soundfile as sf

from srpipe.core import screen
from srpipe.core.config import apply_overrides, data_paths, load_yaml
from srpipe.core.logger import get_logger
from srpipe.subtitle import hear, pauses
from srpipe.subtitle.transcript import silences
from srpipe.tasks import punct
from srpipe.tasks.punct import data, human_cues
from srpipe.tts import CONFIG as TTS_CONFIG
from srpipe.tts.engines import service_model

LOG = get_logger(__name__)
KINDS = ("marked", "long")
TEXT_COLUMN = "transcription"
BATCH_ROWS = 64  # rows of audio in memory at once


@dataclass
class Heard:
    """One clip's words as heard, the silence after each, and the mark after each: UNKNOWN where nothing tells."""

    words: list[str]
    silences_ms: list[int]
    marks: list[int]


def files_of(raw: Path, corpus: str) -> list[Path]:
    """A speech corpus's parquet files, where screen.yaml says they are: .done beside them holds empty namesakes."""
    return sorted((raw / "speech" / corpus).glob(load_yaml(screen.CONFIG)["corpora"]["speech"][corpus]["files"]))


def clips(files: list[Path], per_file: int, words_min: int, marked: bool) -> Iterator[tuple[np.ndarray, data.Line]]:
    """Up to per_file clips of each parquet file of at least words_min words; marked keeps those with a mark inside."""
    for path in files:
        taken = 0
        for batch in pq.ParquetFile(path).iter_batches(batch_size=BATCH_ROWS, columns=["audio", TEXT_COLUMN]):
            for row in batch.to_pylist():
                line = data.labelled(row[TEXT_COLUMN])
                if taken == per_file or len(line.words) < words_min or (marked and not any(line.marks[:-1])):
                    continue
                audio, fs_hz = sf.read(io.BytesIO(row["audio"]["bytes"]), dtype="float32", always_2d=True)
                if fs_hz == hear.FS_HZ:
                    taken += 1
                    yield audio[:, 0], line
            if taken == per_file:
                break


def matched(words: list[str], line: data.Line, marked: bool) -> list[int]:
    """The transcript's mark after each heard word, UNKNOWN for a word the transcript does not have there."""
    marks = [punct.UNKNOWN] * len(words)
    if marked:
        for said, at, size in SequenceMatcher(None, line.words, words, autojunk=False).get_matching_blocks():
            marks[at : at + size] = line.marks[said : said + size]
        marks[-1] = punct.UNKNOWN  # the clip ends there, whatever the sentence does
    return marks


def dump(path: Path, rows: list[Heard]) -> None:
    lines = (json.dumps([x.words, x.silences_ms, x.marks], ensure_ascii=False, separators=(",", ":")) for x in rows)
    path.write_text("".join(f"{line}\n" for line in lines), encoding="utf-8")


def load(path: Path) -> list[Heard]:
    return [Heard(*json.loads(row)) for row in path.read_text(encoding="utf-8").splitlines()]


def path_of(cfg: dict, paths: dict, kind: str) -> Path:
    return human_cues.folder_of(cfg, paths) / f"heard_{kind}.jsonl"


def listen(cfg: dict, paths: dict) -> None:
    """Write heard_marked.jsonl and heard_long.jsonl beside the split's documents."""
    tts = load_yaml(TTS_CONFIG)
    spec = tts["asr_service"]
    recogniser = hear.recogniser(
        service_model(tts, paths["cache"]), spec["threads"], spec["decoding"], spec["max_active_paths"]
    )
    for kind in KINDS:
        source = cfg["heard"][kind]
        files, rows = files_of(paths["raw"], source["corpus"]), []
        per_file = -(-source["clips"] // len(files))
        for audio, line in clips(files, per_file, source["words_min"], kind == "marked"):
            found = hear.words(recogniser, audio, spec["chunk_s"])
            if found:
                words = [word for word, _ in found]
                spans = pauses.spans_ms(audio, [at for _, at in found], hear.FS_HZ)
                rows.append(Heard(words, silences(spans), matched(words, line, kind == "marked")))
                if len(rows) % 200 == 0:
                    LOG.info("%s: %d clips of %s", kind, len(rows), source["corpus"])
        out = path_of(cfg, paths, kind)
        dump(out, rows)
        LOG.info("%s: %d clips, %d words", out, len(rows), sum(len(x.words) for x in rows))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--set", dest="overrides", action="append", default=[], metavar="KEY=VALUE")
    args = parser.parse_args(argv)
    listen(apply_overrides(load_yaml(punct.CONFIG), args.overrides), data_paths())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
