"""Where people end a subtitle cue (KEHOACH 3.21): the QED documents that keep a subtitler's own limits, as labelled
words with the times of their cues, split by talk together with TED's blocks.

python -m srpipe.tasks.punct.human_cues    data/splits/punct/<cues.version> and processed/punct/<cues.version>
"""

from __future__ import annotations

import argparse
import hashlib
import html
import json
import random
import re
import unicodedata
from dataclasses import dataclass, field
from pathlib import Path

from srpipe.core.config import apply_overrides, data_paths, load_yaml
from srpipe.generated import subtitle as rules
from srpipe.subtitle.cues import CLOSERS
from srpipe.tasks import punct
from srpipe.tasks.punct import data

TIME = re.compile(r'<time id="T\d+([SE])" value="(\d+):(\d+):(\d+)[,.](\d{1,3})" ?/>')
TAG = re.compile(r"<[^>]+>")
VIETNAMESE = re.compile("[ăâđêôơưàảãáạằẳẵắặầẩẫấậèẻẽéẹềểễếệìỉĩíịòỏõóọồổỗốộờởỡớợùủũúụừửữứựỳỷỹýỵ]")
SENTENCE_ENDS = ".?!…"
ROLES = ("train", "val", "test")


@dataclass
class Shown:
    """One cue as a person cut it: when it shows, and its text."""

    start_ms: int
    end_ms: int
    text: str


@dataclass
class Document:
    """A video's cues as labelled words."""

    name: str
    cues: list[tuple[int, int, data.Line]] = field(default_factory=list)

    def words(self) -> list[str]:
        return [word for _, _, line in self.cues for word in line.words]

    def ends(self) -> list[int]:
        """Of every word, 1 when its cue ends with it."""
        return [int(k + 1 == len(line.words)) for _, _, line in self.cues for k in range(len(line.words))]


def shown(xml: str) -> list[Shown]:
    """The cues of one OPUS subtitle document: the text between each start and the end that follows it."""
    out, start, held, at = [], None, [], 0
    for mark in TIME.finditer(xml):
        if start is not None:
            held.append(xml[at : mark.start()])
        at = mark.end()
        hours, minutes, seconds = (int(mark[k]) for k in (2, 3, 4))
        now = ((hours * 60 + minutes) * 60 + seconds) * 1000 + int(mark[5].ljust(3, "0"))
        if mark[1] == "S":
            start, held = now, []
        elif start is not None:
            text = unicodedata.normalize("NFC", html.unescape(TAG.sub(" ", " ".join(held))))
            if text := " ".join(text.split()):
                out.append(Shown(start, now, text))
            start = None
    return out


def professional(cues: list[Shown], spec: dict) -> bool:
    """Whether a document keeps a subtitler's limits and writes marks: one that does not says nothing about cutting."""
    n = len(cues)
    if n < spec["cues_min"]:
        return False
    text = " ".join(cue.text for cue in cues)
    words = text.split()
    shares = (
        (sum(len(cue.text) <= rules.LINE_CHARS * rules.LINE_COUNT for cue in cues) / n, spec["fit_share"]),
        (sum(cue.end_ms - cue.start_ms <= spec["ms_max"] for cue in cues) / n, spec["ms_share"]),
        (sum(cue.text.rstrip(CLOSERS)[-1:] in SENTENCE_ENDS for cue in cues) / n, spec["ends_share"]),
        (sum(word.rstrip(CLOSERS)[-1:] in SENTENCE_ENDS for word in words) / len(words), spec["marks_share"]),
        (len(VIETNAMESE.findall(text)) / len(text), spec["letters_share"]),
        (len({cue.text for cue in cues}) / n, spec["unique_share"]),
    )
    return all(share >= least for share, least in shares)


def labelled(name: str, cues: list[Shown]) -> Document:
    doc = Document(name)
    for cue in cues:
        line = data.labelled(cue.text)
        if line.words:
            doc.cues.append((cue.start_ms, max(cue.end_ms, cue.start_ms + 1), line))
    return doc


def runs(words: list[str], size: int) -> set[int]:
    return {hash(tuple(words[k : k + size])) for k in range(len(words) - size + 1)}


def by_role(docs: list[Document], blocks: dict[str, list[str]], spec: dict) -> dict[str, list[Document]]:
    """Each document's role: that of the TED block holding its talk, and of the documents no block holds val_docs and
    test_docs drawn at random; a train document that shares its words with val or test of either corpus is left out."""
    size, most = spec["shingle_words"], spec["shared_max"]
    own = {doc.name: runs(doc.words(), size) for doc in docs}

    def shares(doc: Document, others: set[int]) -> bool:
        return len(own[doc.name] & others) > most * max(1, len(own[doc.name]))

    ted = {role: runs(words, size) for role, words in blocks.items()}
    out, free = {role: [] for role in ROLES}, []
    for doc in docs:
        role = next((role for role in ("test", "val", "train") if shares(doc, ted[role])), None)
        (free if role is None else out[role]).append(doc)
    random.Random(spec["seed"]).shuffle(free)
    val, test = spec["val_docs"], spec["val_docs"] + spec["test_docs"]
    out["val"], out["test"] = out["val"] + free[:val], out["test"] + free[val:test]
    held = set().union(*(own[doc.name] for role in ("val", "test") for doc in out[role]))
    out["train"] = [doc for doc in out["train"] + free[test:] if not shares(doc, held)]
    return {role: sorted(found, key=lambda doc: doc.name) for role, found in out.items()}


def dump(path: Path, docs: list[Document]) -> None:
    rows = (
        {"doc": doc.name, "cues": [[a, b, line.words, line.marks, line.cases] for a, b, line in doc.cues]}
        for doc in docs
    )
    text = "".join(json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n" for row in rows)
    path.write_text(text, encoding="utf-8")


def load(path: Path) -> list[Document]:
    rows = (json.loads(row) for row in path.read_text(encoding="utf-8").splitlines())
    return [Document(row["doc"], [(a, b, data.Line(*rest)) for a, b, *rest in row["cues"]]) for row in rows]


def folder_of(cfg: dict, paths: dict) -> Path:
    return paths["processed"] / punct.BRANCH / cfg["cues"]["version"]


def split(cfg: dict, paths: dict) -> Path:
    """Write the version's split (committed) and its labelled documents (rebuilt)."""
    spec = cfg["cues"]
    ted = paths["processed"] / punct.BRANCH / cfg["split"]["version"]
    found = sorted((paths["raw"] / spec["source"]).glob("*.xml"))
    read = {path.stem: shown(path.read_text(encoding="utf-8")) for path in found}
    docs = [labelled(name, cues) for name, cues in read.items() if professional(cues, spec)]
    blocks = {role: [w for line in data.load(ted / f"{role}.jsonl") for w in line.words] for role in ROLES}
    roles = by_role(docs, blocks, spec)
    out = folder_of(cfg, paths)
    out.mkdir(parents=True, exist_ok=True)
    for role, taken in roles.items():
        dump(out / f"{role}.jsonl", taken)
    folder = paths["splits"] / punct.BRANCH / spec["version"]
    folder.mkdir(parents=True, exist_ok=True)
    names = {role: [doc.name for doc in taken] for role, taken in roles.items()}
    (folder / "docs.json").write_text(json.dumps(names, indent=1) + "\n", encoding="utf-8")
    (folder / "SPLIT.md").write_text(notes(cfg, len(found), roles, out), encoding="utf-8")
    counts = {role: (len(taken), sum(len(doc.cues) for doc in taken)) for role, taken in roles.items()}
    print(f"{len(found)} documents, {len(docs)} kept; documents and cues {counts}, into {out}")
    return folder


def notes(cfg: dict, found: int, roles: dict[str, list[Document]], out: Path) -> str:
    spec = cfg["cues"]
    sha = {path.name: hashlib.sha256(path.read_bytes()).hexdigest() for path in sorted(out.iterdir())}
    lines = [
        f"- `{role}`: {len(docs)} bản, {sum(len(doc.cues) for doc in docs)} câu phụ đề, "
        f"{sum(len(doc.words()) for doc in docs)} từ"
        for role, docs in roles.items()
    ]
    return (
        f"""# punct/{spec["version"]}

Phụ đề tiếng Việt do người làm của kho QED (`raw/{spec["source"]}`), mỗi câu có giờ: nơi học và đo chỗ cắt câu
phụ đề (KẾ HOẠCH §3.21). Trong {found} bản chỉ giữ bản theo đúng giới hạn của nghề, các ngưỡng ở mục `cues` của
`configs/models/punct.yaml`.

Chia theo bài nói, cùng với `punct/{cfg["split"]["version"]}`: bản chứa một bài của khối `val` hay `test` bên ấy thì
theo vai ấy; trong các bản không khối nào chứa, {spec["val_docs"]} bản vào `val` và {spec["test_docs"]} bản vào `test`
(seed {spec["seed"]}). Bản của `train` có hơn {spec["shared_max"]:.0%} số cụm {spec["shingle_words"]} từ trùng với
`val` hay `test` thì bỏ. `docs.json` giữ tên từng bản. Dữ liệu đã gán nhãn ở `processed/punct/{spec["version"]}/`,
dựng lại bằng `make punct-split`.

"""
        + "\n".join(lines)
        + "\n\n"
        + "".join(f"- {name}: {digest}\n" for name, digest in sha.items())
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--set", dest="overrides", action="append", default=[], metavar="KEY=VALUE")
    args = parser.parse_args(argv)
    split(apply_overrides(load_yaml(punct.CONFIG), args.overrides), data_paths())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
