"""TED's subtitles as labelled words (KEHOACH 3.21): each word as the recogniser writes it, with the mark after it and
how it is written, in lines that keep their place, so a split is a block of whole talks.

python -m srpipe.tasks.punct.data init     the pinned starting weights and WordPiece table into cache/punct (network)
python -m srpipe.tasks.punct.data split    data/splits/punct/<version>, and processed/punct/<version> with compounds
"""

from __future__ import annotations

import argparse
import contextlib
import gzip
import hashlib
import json
import math
import random
import re
import unicodedata
import urllib.request
from collections import Counter
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from itertools import pairwise
from pathlib import Path

from srpipe.core import screen
from srpipe.core.config import apply_overrides, data_paths, load_yaml
from srpipe.lang.normalize import LangError, normalize
from srpipe.subtitle.punct import COMPOUNDS
from srpipe.tasks import punct

QUOTES = re.compile("[\"'\u201c\u201d\u2018\u2019()\\[\\]{}«»*]")
DASHES = "-\u2013\u2014"
ASIDE = re.compile(r"\([^)]*\)|\[[^\]]*\]")  # (Laughter), [a translator's note]
MARK = {".": 2, "!": 2, "…": 2, "?": 4, ",": 1, ";": 1, ":": 3}
STRENGTH = {0: 0, 1: 1, 3: 2, 2: 3, 4: 4}  # which mark wins where a word carries several


@dataclass
class Line:
    """Words, lower case, with the mark after each and how each is written: indices into punct.MARKS and CASES."""

    words: list[str]
    marks: list[int]
    cases: list[int]


def labelled(text: str) -> Line:
    """A line of written Vietnamese as labelled words; a token lang_vi reads as several words labels each."""
    out = Line([], [], [])
    for raw in ASIDE.sub(" ", unicodedata.normalize("NFC", text)).replace("--", " ").split():
        token = QUOTES.sub("", raw).strip(DASHES)
        core = token.rstrip(".,;:?!…")
        mark = max((MARK[c] for c in token[len(core) :]), key=STRENGTH.get, default=0)
        core = core.strip(DASHES + "/")
        if not core:
            if out.words and STRENGTH[mark] > STRENGTH[out.marks[-1]]:
                out.marks[-1] = mark
            continue
        shouted = len(core) > 1 and core != core.lower() and core == core.upper()
        case = 2 if shouted else int(core[0].isupper())
        try:
            said = normalize(core).split()
        except LangError:
            said = [core.lower()] if core.isalpha() else []
        for k, word in enumerate(said):
            out.words.append(word)
            out.marks.append(mark if k + 1 == len(said) else 0)
            out.cases.append(case)
    return out


def settled(lines: list[Line]) -> list[Line]:
    """The lines, the last mark UNKNOWN where a line has none and the next opens with a capital: the subtitler left a
    full stop out, and learned as no mark it teaches the net to leave them out."""
    said = [line for line in lines if line.words]
    for line, after in pairwise(said):
        if line.marks[-1] == 0 and after.cases[0]:
            line.marks[-1] = punct.UNKNOWN
    return lines


def lines_of(source: Path) -> list[Line]:
    with gzip.open(source, "rt", encoding="utf-8") as f:
        return settled([labelled(text) for text in f])


def blocks(count: int, spec: dict) -> dict[str, tuple[int, int]]:
    """Each role's block of lines, test last, val before it, gap_lines left out between them."""
    test, val, gap = round(count * spec["test_share"]), round(count * spec["val_share"]), spec["gap_lines"]
    test_at = count - test
    val_at = test_at - gap - val
    return {"train": (0, val_at - gap), "val": (val_at, val_at + val), "test": (test_at, count)}


def transcripts(paths: dict, kinds: list[str]) -> Iterator[list[str]]:
    """The words of every screened clip of the corpora of kinds: spoken Vietnamese without marks."""
    for kind in kinds:
        for clip in screen.kept_clips(load_yaml(screen.CONFIG), paths, kind):
            with contextlib.suppress(LangError):
                yield normalize(clip.text or "").split()


def compounds(lines: list[Line], heard: Iterable[list[str]], spec: dict) -> list[tuple[str, str]]:
    """Pairs of neighbouring words, unmarked between where marks are known, that come together far more often than
    apart."""
    single, pair, total = Counter(), Counter(), 0
    for line in lines:
        single.update(line.words)
        total += len(line.words)
        pair.update((a, b) for a, b, mark in zip(line.words, line.words[1:], line.marks, strict=False) if not mark)
    for words in heard:
        single.update(words)
        total += len(words)
        pair.update(pairwise(words))
    out = []
    for (a, b), seen in pair.items():
        if seen < spec["count_min"]:
            continue
        pmi = math.log2(seen * total / (single[a] * single[b]))
        if pmi >= spec["npmi_min"] * -math.log2(seen / total):
            out.append((a, b))
    return sorted(out)


def passages(lines: list[Line], block: tuple[int, int], spec: dict) -> list[Line]:
    """Runs of whole consecutive sentences, as long as a note: what eval scores."""
    rng, out = random.Random(spec["seed"]), []
    while len(out) < spec["passages"]:
        at, size = rng.randrange(block[0], block[1] - spec["sentences"][1]), rng.randint(*spec["sentences"])
        taken = [line for line in lines[at : at + size] if line.words]
        if not taken or any(line.marks[-1] not in punct.ENDS for line in taken):
            continue
        joined = Line(*([v for line in taken for v in getattr(line, name)] for name in ("words", "marks", "cases")))
        if spec["words"][0] <= len(joined.words) <= spec["words"][1]:
            out.append(joined)
    return out


def dump(path: Path, lines: list[Line]) -> None:
    rows = (json.dumps([x.words, x.marks, x.cases], ensure_ascii=False, separators=(",", ":")) for x in lines)
    path.write_text("".join(f"{row}\n" for row in rows), encoding="utf-8")


def load(path: Path) -> list[Line]:
    return [Line(*json.loads(row)) for row in path.read_text(encoding="utf-8").splitlines()]


def split(cfg: dict, paths: dict) -> Path:
    """Write the version's split (committed) and its labelled lines, test passages and compounds (rebuilt)."""
    source, version = paths["raw"] / cfg["source"], cfg["split"]["version"]
    lines = lines_of(source)
    cut = blocks(len(lines), cfg["split"])
    out = paths["processed"] / punct.BRANCH / version
    out.mkdir(parents=True, exist_ok=True)
    for role, (first, last) in cut.items():
        dump(out / f"{role}.jsonl", lines[first:last])
    dump(out / "test_passages.jsonl", passages(lines, cut["test"], cfg["eval"]))
    heard = transcripts(paths, cfg["compounds"]["kinds"])
    pairs = compounds(lines[slice(*cut["train"])], heard, cfg["compounds"])
    (out / COMPOUNDS).write_text("".join(f"{a} {b}\n" for a, b in pairs), encoding="utf-8")
    folder = paths["splits"] / punct.BRANCH / version
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "blocks.json").write_text(json.dumps(cut) + "\n", encoding="utf-8")
    words = {role: sum(len(x.words) for x in lines[a:b]) for role, (a, b) in cut.items()}
    (folder / "SPLIT.md").write_text(notes(cfg, source, cut, words, len(pairs), out), encoding="utf-8")
    print(f"{len(lines)} lines, words {words}, {len(pairs)} compounds, into {out}")
    return folder


def notes(cfg: dict, source: Path, cut: dict, words: dict, pairs: int, out: Path) -> str:
    version, gap, spec = cfg["split"]["version"], cfg["split"]["gap_lines"], cfg["eval"]
    sha = {f.name: hashlib.sha256(f.read_bytes()).hexdigest() for f in (source, *sorted(out.iterdir()))}
    roles = [f"- `{role}`: dòng {a} tới {b - 1}, {words[role]} từ" for role, (a, b) in cut.items()]
    text = f"""# punct/{version}

Phụ đề TED tiếng Việt, mỗi dòng một câu, các bài nói nối nhau theo thứ tự trong `raw/{cfg["source"]}`. Mỗi vai một
khối dòng liền nhau, cách nhau {gap} dòng không vai nào nhận, nên một bài nói không bao giờ nằm ở hai vai
(KẾ HOẠCH §3.21). `blocks.json` giữ khoảng dòng. Dòng không có dấu kết câu mà dòng sau viết hoa là chỗ người dịch
quên chấm: dấu của từ cuối để không rõ ({punct.UNKNOWN}), không học, không chấm. Chữ đã gán nhãn, {spec["passages"]}
đoạn thử (seed {spec["seed"]}) và {pairs} từ ghép, đếm trên `train` và lời các kho tiếng nói của repo, ở
`processed/punct/{version}/`, dựng lại bằng `make punct-split`.

"""
    return text + "\n".join(roles) + "\n\n" + "".join(f"- {name}: {digest}\n" for name, digest in sha.items())


def init(cfg: dict, paths: dict) -> None:
    """Fetch the pinned starting weights and vocabulary into cache/punct, each checked against its sha256."""
    folder = punct.cache_dir(paths)
    folder.mkdir(parents=True, exist_ok=True)
    for name, spec in (("init.bin", cfg["init"]["weights"]), ("vocab.txt", cfg["init"]["vocab"])):
        out = folder / name
        if not out.exists():
            urllib.request.urlretrieve(spec["url"], out)
        if hashlib.sha256(out.read_bytes()).hexdigest() != spec["sha256"]:
            raise SystemExit(f"{out} differs from the pinned sha256")
        print(f"{out}: as pinned")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("step", choices=["init", "split"])
    parser.add_argument("--set", dest="overrides", action="append", default=[], metavar="KEY=VALUE")
    args = parser.parse_args(argv)
    cfg, paths = apply_overrides(load_yaml(punct.CONFIG), args.overrides), data_paths()
    (init if args.step == "init" else split)(cfg, paths)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
