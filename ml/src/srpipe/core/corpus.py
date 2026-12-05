"""Every clip of a corpus under raw/, named as a split names it (KEHOACH 4.4.1): a file under raw/, or
<parquet under raw/>#<row> for a corpus packed as Hugging Face audio parquet. Each corpus declares its layout in
configs/common/screen.yaml. AudioSet's segment lists give the classes of clips named by their YouTube id."""

from __future__ import annotations

import csv
import functools
import json
import re
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

import pyarrow.parquet as pq

from srpipe.generated import lang_vi
from srpipe.lang import g2p
from srpipe.lang.normalize import LangError, normalize

AUDIO_SUFFIXES = (".wav", ".flac", ".mp3")
TEXT_COLUMN = "transcription"
CHUNK_CHARS = 200
NORTH = lang_vi.DIALECTS.index("north")
AUDIOSET_ID = re.compile(r"[A-Za-z0-9_-]{11}")  # a YouTube id: AudioSet names its clips so
AUDIOSET_CLASS_INDEX = "class_labels_indices.csv"
AUDIOSET_SEGMENT_LISTS = ("balanced_train_segments.csv", "eval_segments.csv", "unbalanced_train_segments.csv")


@dataclass(frozen=True)
class Clip:
    item: str
    speaker: str | None = None
    text: str | None = None


def common_voice(root: Path, raw: Path, spec: dict) -> Iterator[Clip]:
    """The clips of spec's lists (validated.tsv, other.tsv, ...) in each release directory, speaker the client id."""
    for release in sorted(root.glob(spec["dirs"])):
        for name in spec["lists"]:
            with (release / name).open(encoding="utf-8", newline="") as f:
                for row in csv.DictReader(f, delimiter="\t", quoting=csv.QUOTE_NONE):
                    item = (release / "clips" / row["path"]).relative_to(raw)
                    yield Clip(str(item), row["client_id"], row["sentence"])


def vivos(root: Path, raw: Path, spec: dict) -> Iterator[Clip]:
    """<part>/waves/<speaker>/*.wav beside <part>/prompts.txt of '<id> <text>' lines, for each part of spec."""
    for part in spec["parts"]:
        lines = (root / part / "prompts.txt").read_text(encoding="utf-8").splitlines()
        prompts = dict(line.split(" ", 1) for line in lines if " " in line)
        for wav in sorted((root / part / "waves").glob("*/*.wav")):
            yield Clip(str(wav.relative_to(raw)), wav.parent.name, prompts.get(wav.stem))


def parquet(root: Path, raw: Path, spec: dict) -> Iterator[Clip]:
    """Every row of the parquet files spec matches, its text from spec's text column (transcription when it names
    none) and its speaker from spec's speaker column, none when it names none."""
    text, speaker = spec.get("text", TEXT_COLUMN), spec.get("speaker")
    for path in sorted(root.glob(spec["files"])):
        name = path.relative_to(raw)
        table = pq.read_table(path, columns=[text] + ([speaker] if speaker else []))
        texts = table.column(text).to_pylist()
        speakers = table.column(speaker).to_pylist() if speaker else [None] * len(texts)
        for row, (said, who) in enumerate(zip(texts, speakers, strict=True)):
            yield Clip(f"{name}#{row}", who, said)


def files(root: Path, raw: Path, spec: dict) -> Iterator[Clip]:
    """Every audio file under the corpus, untranscribed: noise and room impulse responses."""
    for path in sorted(p for p in root.rglob("*") if p.suffix.lower() in AUDIO_SUFFIXES):
        yield Clip(str(path.relative_to(raw)))


def spans(root: Path, raw: Path, spec: dict) -> Iterator[Clip]:
    """The spans srpipe.core.spans cut from the corpus's long rows, as interim/spans/<name>.tsv lists them."""
    with (raw.parent / "interim" / "spans" / f"{root.name}.tsv").open(encoding="utf-8", newline="") as f:
        for row in csv.DictReader(f, delimiter="\t", quoting=csv.QUOTE_NONE):
            yield Clip(row["item"], row["speaker"] or None, row["text"])


def app_rows(tsv: Path) -> list[dict]:
    """Rows of raw/app/<dataset>.tsv as the worker wrote it from a frozen dataset (KEHOACH 10.9): seconds as a float,
    words as {word, start, end} in seconds."""
    with tsv.open(encoding="utf-8", newline="") as f:
        rows = list(csv.DictReader(f, delimiter="\t", quoting=csv.QUOTE_NONE))
    for row in rows:
        row["seconds"] = float(row["seconds"])
        row["words"] = [{"start": start, "end": end, "word": word} for start, end, word in json.loads(row["words"])]
    return rows


def app_clips(row: dict, spec: dict) -> list[tuple[str, str]]:
    """Item and text of each clip a dataset row gives: the whole recording within max_s, else the runs of its own word
    times as spans.runs cuts them; a longer recording without word times gives none."""
    if row["seconds"] <= spec["max_s"]:
        return [(row["item"], row["text"])]
    if not row["words"]:
        return []
    # Imported here: spans imports this module.
    from srpipe.core.spans import runs

    cut = runs(row["words"], spec["max_s"], spec["min_gap_s"], spec["margin_s"], row["seconds"])
    return [(f"{row['item']}@{start:.3f}-{end:.3f}", " ".join(said)) for start, end, said in cut]


def app(root: Path, raw: Path, spec: dict) -> Iterator[Clip]:
    """The clips of a dataset the web froze, read from raw/app/<dataset>.tsv beside its folder (KEHOACH 10.8)."""
    for row in app_rows(root.parent / f"{root.name}.tsv"):
        for item, text in app_clips(row, spec):
            yield Clip(item, row["speaker"], text)


# What a corpus imported on the web lists of itself, when it lists anything (KEHOACH 10.9).
IMPORT_LIST = "metadata.tsv"


def imported(root: Path, raw: Path, spec: dict) -> Iterator[Clip]:
    """A corpus imported on the web (KEHOACH 10.9): the rows of metadata.tsv (file, text, speaker) when it has one, else
    every audio file under it, untranscribed. A row naming a file outside the corpus stops the read."""
    listing = root / IMPORT_LIST
    if not listing.exists():
        yield from files(root, raw, spec)
        return
    with listing.open(encoding="utf-8", newline="") as f:
        for row in csv.DictReader(f, delimiter="\t", quoting=csv.QUOTE_NONE):
            named = PurePosixPath(row["file"])
            if named.is_absolute() or ".." in named.parts:
                raise ValueError(f"{listing}: {row['file']} lies outside the corpus")
            yield Clip(str((root / named).relative_to(raw)), row.get("speaker") or None, row.get("text") or None)


LAYOUTS = {
    "common_voice": common_voice,
    "vivos": vivos,
    "parquet": parquet,
    "files": files,
    "spans": spans,
    "app": app,
    "import": imported,
}


def clips(raw: Path, kind: str, name: str, spec: dict) -> list[Clip]:
    """Every clip of raw/<kind>/<name> in a fixed order, read by the layout spec names."""
    return list(LAYOUTS[spec["layout"]](raw / kind / name, raw, spec))


def audioset_class_names(labels: Path) -> dict[str, str]:
    """AudioSet's class name of each machine id, from the class index under labels."""
    with (labels / AUDIOSET_CLASS_INDEX).open(encoding="utf-8", newline="") as f:
        return {row["mid"]: row["display_name"] for row in csv.DictReader(f)}


def audioset_classes(labels: Path, ids: set[str]) -> dict[str, frozenset[str]]:
    """The class names AudioSet's segment lists under labels give each YouTube id of ids they list."""
    names = audioset_class_names(labels)
    found: dict[str, set[str]] = {}
    for listing in AUDIOSET_SEGMENT_LISTS:
        with (labels / listing).open(encoding="utf-8") as f:
            for line in f:
                clip, _, rest = line.partition(",")
                if clip in ids:
                    # A row is: id, start, end, "mid,mid,...".
                    found.setdefault(clip, set()).update(names[mid] for mid in rest.split('"')[1].split(","))
    return {clip: frozenset(classes) for clip, classes in found.items()}


def read_text(text: str) -> tuple[list[str], int]:
    """Normalised syllables of text, read in pieces short enough for normalize, and how many pieces it refused."""
    out: list[str] = []
    refused = 0
    piece: list[str] = []
    for word in [*text.split(), None]:
        if word is not None and sum(map(len, piece)) + len(piece) + len(word) <= CHUNK_CHARS:
            piece.append(word)
            continue
        if piece:
            try:
                out += normalize(" ".join(piece)).split()
            except LangError:
                refused += 1
        piece = [word] if word is not None else []
    return out, refused


def words(text: str) -> list[str]:
    """Normalised syllables of text; a piece normalize refuses is dropped."""
    return read_text(text)[0]


def says(syllables: list[str], phrase: list[str]) -> bool:
    """Whether phrase occurs in syllables as consecutive syllables."""
    n = len(phrase)
    return any(syllables[k : k + n] == phrase for k in range(len(syllables) - n + 1))


@functools.cache
def reading(syllable: str) -> tuple[str, ...]:
    """The units of a normalised syllable in the north reading, so "lí" reads as "lý"; itself when spelling cannot
    build it."""
    try:
        (syllable_read,) = g2p.syllables(syllable, NORTH)
    except (LangError, ValueError):
        return (syllable,)
    return tuple(syllable_read.units())


def sounds(text: str) -> list[tuple[str, ...]]:
    """The syllables of text as the north says them: two spellings of one phrase compare equal."""
    return [reading(s) for s in words(text)]
