"""Read split files and check the rules of KEHOACH 1.3 on each split version (KEHOACH 4.4.1); cut the split of a
dataset the web froze (KEHOACH 10.9). Usage: python -m srpipe.core.splits <dataset>"""

from __future__ import annotations

import argparse
import hashlib
import re
import shutil
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from srpipe.core import corpus, screen
from srpipe.core.config import data_paths, load_yaml

ORIGINS = frozenset({"public", "board", "synth", "scene", "web"})
ROLES = frozenset({"train", "val", "calib", "test"})
LEARNING_ROLES = frozenset({"train", "val", "calib"})
ABSENT = "-"
SECONDS_PER_HOUR = 3600.0
CHECKSUM_LINE = re.compile(r"^- (\S+\.txt): ([0-9a-f]{64})\s*$")
APP_ROLES = ("train", "val", "test")
# A web dataset's folder under raw/app and its manifest's sha256, as APP= names them (KEHOACH 10.9).
APP_FOLDER = re.compile(r"^[a-z][a-z0-9_]{0,39}_v[1-9][0-9]{0,5}$")
SHA256_HEX = re.compile(r"^[0-9a-f]{64}$")
DERIVED_CODE = 6  # hex digits of a derived split's code
# A dataset row's source as the web names it, and the origin its clips take in a split.
APP_ORIGINS = {"BROWSER": "web", "BOARD": "board"}
# The web's name for words the asr service heard that no person has edited (KEHOACH 10.8).
UNEDITED = "ASR"


@dataclass(frozen=True)
class Row:
    item: str
    spk: str
    room: str
    origin: str


def role_of(name: str) -> str:
    """The role a split file plays: its stem up to the first underscore, so test_neg.txt is a test set."""
    return Path(name).stem.split("_", 1)[0]


def sha256_of(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def read_split(path: Path) -> list[Row]:
    """Rows of one split file: item, spk, room and origin separated by tabs, blank lines skipped."""
    rows = []
    for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
        if not line.strip():
            continue
        fields = line.split("\t")
        if len(fields) != 4 or fields[3] not in ORIGINS:
            raise ValueError(f"{path.name}:{number}: want item, spk, room, origin separated by tabs")
        rows.append(Row(*fields))
    return rows


def clip_rows(clips: list[corpus.Clip], origin: str) -> list[Row]:
    """Clips as split rows, ABSENT for a speaker the corpus does not name and for the room."""
    return [Row(c.item, c.speaker or ABSENT, ABSENT, origin) for c in clips]


def hours(rows: list[Row], seconds: dict[str, float]) -> float:
    return sum(seconds[r.item] for r in rows) / SECONDS_PER_HOUR


def line(row: Row) -> str:
    return "\t".join((row.item, row.spk, row.room, row.origin))


def speaker_roles(speakers: set[str], fractions: dict[str, float], rest: str, seed: int) -> dict[str, str]:
    """Each speaker's role: the sorted speakers shuffled once with the seed, each role of fractions taking its share
    in turn and rest taking what is left, so a speaker never sits in two roles."""
    ranked = sorted(speakers)
    order = [ranked[k] for k in np.random.default_rng(seed).permutation(len(ranked))]
    roles, start = {}, 0
    for role, fraction in fractions.items():
        count = round(fraction * len(order))
        roles |= dict.fromkeys(order[start : start + count], role)
        start += count
    return roles | dict.fromkeys(order[start:], rest)


def write_version(directory: Path, files: dict[str, list[Row]], notes: str) -> None:
    """Write each split file, then SPLIT.md: the notes, then '- <file>: <sha256>' for every file (KEHOACH 4.4.1)."""
    directory.mkdir(parents=True, exist_ok=True)
    for name, rows in files.items():
        (directory / name).write_text("".join(line(row) + "\n" for row in rows), encoding="utf-8")
    sums = "".join(f"- {name}: {sha256_of(directory / name)}\n" for name in files)
    (directory / "SPLIT.md").write_text(f"{notes.rstrip()}\n\n{sums}", encoding="utf-8")


def derived_name(base: str, apps: list[tuple[str, str]]) -> str:
    """<base>+<code>: base joined with web datasets, each (folder, manifest sha256), code the first 6 hex of the
    sha256 of "base|folder:sha256|..." in folder order, as the api names it when a chain starts (KEHOACH 10.9)."""
    text = "|".join([base, *(f"{folder}:{sha}" for folder, sha in sorted(apps))])
    return f"{base}+{hashlib.sha256(text.encode('utf-8')).hexdigest()[:DERIVED_CODE]}"


def derived_base(name: str, apps: list[tuple[str, str]]) -> str:
    """The split a derived split name was built on, the part before its +: a chain's steps all read the name, so the
    join takes its base from it, refused unless apps give that very name."""
    base = name.rpartition("+")[0]
    if not base or name != derived_name(base, apps):
        raise ValueError(f"{name}: these datasets on {base or '<split>'} give {derived_name(base, apps)}")
    return base


def parse_apps(text: str) -> list[tuple[str, str]]:
    """The datasets of APP=: <folder>:<manifest sha256>, comma-separated, as the worker copied them under raw/app."""
    pairs = [part.partition(":") for part in text.split(",") if part]
    if not pairs or any(not APP_FOLDER.match(folder) or not SHA256_HEX.match(sha) for folder, _, sha in pairs):
        raise ValueError(f"{text!r}: want <name>_v<N>:<manifest sha256>, comma-separated")
    return [(folder, sha) for folder, _, sha in pairs]


def one_role_each(files: dict[str, list[Row]]) -> tuple[dict[str, list[Row]], int]:
    """files with every speaker held in one role: datasets of other names may give one person other roles, so each goes
    to the strictest role they hold in any file, test then val then train, and a test voice never reaches learning;
    the files and how many speakers moved."""
    strict = {role: rank for rank, role in enumerate(("test", "val", "train"))}
    held: dict[str, str] = {}
    for name, rows in files.items():
        for row in rows:
            role = role_of(name)
            if row.spk != ABSENT and strict.get(role, len(strict)) < strict.get(held.get(row.spk, ""), len(strict)):
                held[row.spk] = role
    out: dict[str, list[Row]] = {}
    moved: set[str] = set()
    for name, rows in files.items():
        role, rest = role_of(name), name[len(role_of(name)) :]
        for row in rows:
            target = held.get(row.spk, role)
            moved |= {row.spk} if target != role else set()
            out.setdefault(f"{target}{rest}", []).append(row)
    return dict(sorted(out.items())), len(moved)


def join_version(base: Path, out: Path, added: dict[str, list[Row]], notes: str) -> None:
    """A derived split at out: every split file of base byte for byte, so its builds are linked rather than run again;
    added's files written, a name base already has holding base's rows then the new ones not among them; then SPLIT.md
    as write_version writes it."""
    if not any(base.glob("*.txt")):
        raise FileNotFoundError(f"{base}: no split files to derive from")
    out.mkdir(parents=True, exist_ok=True)
    names = sorted({path.name for path in base.glob("*.txt")} | set(added))
    for name in names:
        if name not in added:
            shutil.copyfile(base / name, out / name)
            continue
        held = read_split(base / name) if (base / name).is_file() else []
        seen = {row.item for row in held}
        rows = held + [row for row in added[name] if row.item not in seen]
        (out / name).write_text("".join(line(row) + "\n" for row in rows), encoding="utf-8")
    sums = "".join(f"- {name}: {sha256_of(out / name)}\n" for name in names)
    (out / "SPLIT.md").write_text(f"{notes.rstrip()}\n\n{sums}", encoding="utf-8")


def versions(splits_root: Path) -> list[Path]:
    """Every directory under splits_root that holds split files, e.g. splits/wake/v1."""
    return sorted({path.parent for path in splits_root.rglob("*.txt")})


def _files_in(files: dict[str, list[Row]], role: str) -> list[Row]:
    return [row for name, rows in files.items() if role_of(name) == role for row in rows]


def _unknown_roles(files: dict[str, list[Row]]) -> list[str]:
    unknown = [name for name in files if role_of(name) not in ROLES]
    return [f"{name}: role {role_of(name)!r} is none of {sorted(ROLES)}" for name in unknown]


def _speakers_across_roles(files: dict[str, list[Row]]) -> list[str]:
    roles_of: dict[str, set[str]] = {}
    for name, rows in files.items():
        # int8 calibration draws from the learning material, so it shares speakers with train.
        role = "train" if role_of(name) == "calib" else role_of(name)
        for row in rows:
            if row.spk != ABSENT:
                roles_of.setdefault(row.spk, set()).add(role)
    return [f"speaker {spk} sits in {sorted(roles)}" for spk, roles in sorted(roles_of.items()) if len(roles) > 1]


def _synth_in_test(files: dict[str, list[Row]]) -> list[str]:
    problems = []
    for name, rows in files.items():
        count = sum(row.origin == "synth" for row in rows)
        if role_of(name) == "test" and count:
            problems.append(f"{name}: {count} synthetic rows in a test set")
    return problems


def _calib_meets_test(files: dict[str, list[Row]]) -> list[str]:
    shared = {row.item for row in _files_in(files, "calib")} & {row.item for row in _files_in(files, "test")}
    return [f"{len(shared)} items in both calib and test, e.g. {min(shared)}"] if shared else []


def _no_unseen_room(files: dict[str, list[Row]]) -> list[str]:
    test_rooms = {row.room for row in _files_in(files, "test") if row.origin == "board"}
    learning = [row for role in sorted(LEARNING_ROLES) for row in _files_in(files, role)]
    learning_rooms = {row.room for row in learning if row.origin == "board"}
    if test_rooms and test_rooms <= learning_rooms:
        return [f"every board room of the test sets also feeds learning: {sorted(test_rooms)}"]
    return []


def _checksums(directory: Path, names: list[str]) -> list[str]:
    split_md = directory / "SPLIT.md"
    if not split_md.exists():
        return ["SPLIT.md is missing"]
    recorded = {}
    for line in split_md.read_text(encoding="utf-8").splitlines():
        match = CHECKSUM_LINE.match(line)
        if match:
            recorded[match.group(1)] = match.group(2)
    problems = [f"SPLIT.md names {name}, which is not here" for name in sorted(set(recorded) - set(names))]
    for name in names:
        if name not in recorded:
            problems.append(f"SPLIT.md has no sha256 for {name}")
        elif recorded[name] != sha256_of(directory / name):
            problems.append(f"{name} no longer matches its sha256 in SPLIT.md")
    return problems


def check_version(directory: Path) -> list[str]:
    """Every broken rule in one split version as a readable line; empty when the version is sound."""
    files = {path.name: read_split(path) for path in sorted(directory.glob("*.txt"))}
    return (
        _unknown_roles(files)
        + _speakers_across_roles(files)
        + _synth_in_test(files)
        + _calib_meets_test(files)
        + _no_unseen_room(files)
        + _checksums(directory, list(files))
    )


def clip_seconds(item: str, whole_s: float) -> float:
    """Seconds of a clip: its span when it names one, else the whole recording's."""
    _, _, span = item.partition("@")
    if not span:
        return whole_s
    start, end = (float(v) for v in span.split("-"))
    return end - start


def app_split(name: str, spec: dict, paths: dict[str, Path]) -> tuple[Path, list[str]]:
    """Write the split of the dataset name from raw/app/<name>.tsv into interim/app/<name>/, a file per role, each clip
    in the role its speaker holds in the manifest; the folder and every broken rule, unedited ASR text outside train
    and a source the web does not name among them."""
    rows = corpus.app_rows(paths["raw"] / "app" / f"{name}.tsv")
    files: dict[str, list[Row]] = {f"{role}.txt": [] for role in APP_ROLES}
    seconds: dict[str, float] = {}
    problems, left_out = [], 0
    for row in rows:
        role = row["role"].lower()
        if row["source"] not in APP_ORIGINS:
            problems.append(f"{row['item']}: source {row['source']!r} is none of {sorted(APP_ORIGINS)}")
            continue
        if row["text_source"] == UNEDITED and role != "train":
            problems.append(f"{row['item']}: unedited ASR text in {role}")
        clips = corpus.app_clips(row, spec)
        left_out += not clips
        for item, _ in clips:
            room = row.get("room") or ABSENT
            files.setdefault(f"{role}.txt", []).append(Row(item, row["speaker"], room, APP_ORIGINS[row["source"]]))
            seconds[item] = clip_seconds(item, row["seconds"])
    table = "".join(
        f"| `{file}` | {len(kept)} | {hours(kept, seconds):.3f} | {len({row.spk for row in kept})} |\n"
        for file, kept in files.items()
    )
    notes = (
        f"# app/{name}\n\nCut by `make app-split DATASET={name}` from raw/app/{name}.tsv, the dataset the web froze "
        f"(KEHOACH 10.9): each clip in the role its speaker holds in the manifest, a recording longer than "
        f"{spec['max_s']} s cut at its own word times; {left_out} longer recordings without word times left out.\n\n"
        f"| File | Clips | Hours | Speakers |\n|---|---|---|---|\n{table}"
    )
    out = paths["interim"] / "app" / name
    write_version(out, files, notes)
    return out, problems + check_version(out)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Cut and check the split of a dataset the web froze (KEHOACH 10.9).")
    parser.add_argument("dataset", help="<name>_v<N>, as a worker copied it under raw/app")
    args = parser.parse_args(argv)
    paths = data_paths()
    if not (paths["raw"] / "app" / f"{args.dataset}.tsv").is_file():
        print(f"no raw/app/{args.dataset}.tsv: build the dataset from its page on the web, which copies it here")
        return 1
    out, problems = app_split(args.dataset, load_yaml(screen.CONFIG)["app"], paths)
    print((out / "SPLIT.md").read_text(encoding="utf-8"), end="")
    for problem in problems:
        print(f"broken: {problem}")
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main())
