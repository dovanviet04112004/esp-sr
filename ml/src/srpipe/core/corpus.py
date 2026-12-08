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

import pyarrow as pa
import pyarrow.parquet as pq

from srpipe.core.audio_io import PARQUET_AUDIO_COLUMN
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


# The forms a corpus imported on the web may take, and the columns each names (KEHOACH 10.9).
IMPORT_LIST = "metadata.tsv"
IMPORT_FILE_COLUMN = "file"
HF_LISTS = ("metadata.csv", "metadata.jsonl")
HF_FILE_COLUMN = "file_name"
IMPORT_TEXT_COLUMNS = ("text", "transcription", "sentence", "transcript")
IMPORT_SPEAKER_COLUMNS = ("speaker", "speaker_id", "client_id")
PAIR_TEXT_SUFFIX = ".txt"


def first_column(names, columns: tuple[str, ...]) -> str | None:
    return next((column for column in columns if column in names), None)


def cell(row: dict, column: str | None) -> str | None:
    value = row.get(column) if column else None
    return None if value is None or str(value).strip() == "" else str(value).strip()


def listing_rows(listing: Path) -> list[dict]:
    """Rows of a corpus's listing: metadata.tsv tab-separated without quoting, metadata.csv as RFC 4180,
    metadata.jsonl one JSON object a line; a byte order mark at the start is dropped."""
    with listing.open(encoding="utf-8-sig", newline="") as f:
        if listing.suffix == ".jsonl":
            return [json.loads(line) for line in f if line.strip()]
        if listing.suffix == ".csv":
            return list(csv.DictReader(f))
        return list(csv.DictReader(f, delimiter="\t", quoting=csv.QUOTE_NONE))


def listed(raw: Path, listing: Path, file_column: str) -> Iterator[Clip]:
    """The clips a listing names, each file relative to the listing's own folder."""
    rows = listing_rows(listing)
    names = rows[0].keys() if rows else ()
    text, speaker = first_column(names, IMPORT_TEXT_COLUMNS), first_column(names, IMPORT_SPEAKER_COLUMNS)
    for k, row in enumerate(rows):
        if row.get(file_column) is None:
            raise ValueError(f"{listing}: row {k + 1} has no {file_column}")
        named = PurePosixPath(str(row[file_column]))
        if named.is_absolute() or ".." in named.parts:
            raise ValueError(f"{listing}: {row[file_column]} lies outside the corpus")
        yield Clip(str((listing.parent / named).relative_to(raw)), cell(row, speaker), cell(row, text))


def parquet_rows(raw: Path, path: Path) -> Iterator[Clip]:
    """Each row of a Hugging Face audio parquet as <file>#<row>, refused when no audio column holds the bytes."""
    schema = pq.ParquetFile(path).schema_arrow
    audio = schema.field(PARQUET_AUDIO_COLUMN) if PARQUET_AUDIO_COLUMN in schema.names else None
    if audio is None or not pa.types.is_struct(audio.type) or audio.type.get_field_index("bytes") < 0:
        raise ValueError(f"{path}: no {PARQUET_AUDIO_COLUMN} column holding bytes")
    text, speaker = first_column(schema.names, IMPORT_TEXT_COLUMNS), first_column(schema.names, IMPORT_SPEAKER_COLUMNS)
    rows = pq.read_table(path, columns=[c for c in (text, speaker) if c]).to_pylist()
    name = path.relative_to(raw)
    for k, row in enumerate(rows):
        yield Clip(f"{name}#{k}", cell(row, speaker), cell(row, text))


def imported(root: Path, raw: Path, spec: dict) -> Iterator[Clip]:
    """A corpus imported on the web, read as the first form it has (KEHOACH 10.9): a root metadata.tsv, Hugging Face
    metadata.csv or metadata.jsonl listings, Hugging Face audio parquet, audio files beside a .txt of the same name,
    else every audio file untranscribed. A row naming a file outside the corpus stops the read."""
    if (root / IMPORT_LIST).is_file():
        yield from listed(raw, root / IMPORT_LIST, IMPORT_FILE_COLUMN)
        return
    below = sorted(root.rglob("*"))
    if listings := [p for p in below if p.name in HF_LISTS and p.is_file()]:
        for listing in listings:
            yield from listed(raw, listing, HF_FILE_COLUMN)
        return
    if parquets := [p for p in below if p.suffix == ".parquet" and p.is_file()]:
        for path in parquets:
            yield from parquet_rows(raw, path)
        return
    audio = [p for p in below if p.suffix.lower() in AUDIO_SUFFIXES and p.is_file()]
    if pairs := [(p, p.with_suffix(PAIR_TEXT_SUFFIX)) for p in audio if p.with_suffix(PAIR_TEXT_SUFFIX).is_file()]:
        for path, said in pairs:
            yield Clip(str(path.relative_to(raw)), None, " ".join(said.read_text(encoding="utf-8-sig").split()) or None)
        return
    yield from files(root, raw, spec)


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
