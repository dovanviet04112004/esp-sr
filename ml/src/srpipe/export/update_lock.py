"""Record what a branch deploys (CLAUDE.md 4.3, KEHOACH 6.3): meta.json in the branch's folder and its row of the lock,
both the process's chip's (ADR-0053), every file with the image entry it becomes and its sha256, the grid the model
learned on, the run it came from and the split files it learned from.
Run: python -m srpipe.export.update_lock <branch> <run> <entry>:<espdl|norm|units>:<file>... [--field key=value]
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
from dataclasses import dataclass
from pathlib import Path

import yaml

from srpipe.core.config import data_paths
from srpipe.export import pack_models
from srpipe.generated import grid

LOCK, MODELS = pack_models.LOCK, pack_models.MODELS
META_FILE = "meta.json"
LOCK_VERSION = 1  # of a chip's first lock, as the S3 lock reads


@dataclass(frozen=True)
class Deployed:
    """One file of a branch, deployed as the model image entry of that name and kind."""

    path: Path
    entry: str
    kind: str


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def learnt_from(run: Path, board: dict | None = None) -> dict:
    """The run's split and the train files of its split.lock, each with its sha256, and the board sessions it learnt,
    its config's eval.board or else board, the same mapping; for a run imported pretrained, which learnt nothing here,
    the extractor and the pin of its weights (KEHOACH 4.4); for a server's detect package, the package, its model.pt
    and the train list calibration drew from (KEHOACH 3.18)."""
    cfg = yaml.safe_load((run / "config.resolved.yaml").read_text(encoding="utf-8"))
    rows = [line.split(maxsplit=1) for line in (run / "split.lock").read_text(encoding="utf-8").splitlines() if line]
    if "package" in cfg:
        model = json.loads((run / "model.onnx.json").read_text(encoding="utf-8"))
        return {
            "package": cfg["package"],
            "model": {"file": "model.pt", "sha256": model["model_sha256"]},
            "calibrated_on": [{"file": name, "sha256": digest} for digest, name in rows if name.startswith("train")],
        }
    if "split" not in cfg and "package" in cfg["source"]:
        source = cfg["source"]
        weights = {"file": source["file"], "sha256": source["sha256"]}
        return {"pretrained": f"{source['package']} {source['version']}", "weights": weights}
    if "split" not in cfg:
        source = cfg["source"]
        weights = source["pins"]["args"][0]
        return {"pretrained": source["extractor"], "weights": {"file": weights} | source["pins"]["files"][weights]}
    learnt = {
        "split": cfg["split"]["version"],
        "train": [{"file": name, "sha256": digest} for digest, name in rows if name.startswith("train")],
    }
    spec = cfg.get("eval", {}).get("board", {}) if board is None else board
    return learnt | ({"board": named} if (named := board_learnt(spec)) else {})


def board_learnt(board: dict) -> list[dict]:
    """The board sessions a run learnt, board's train under its manifest (KEHOACH 3.11, 3.12), each with its sha256 in
    that manifest: recordings of a person, so the lock names what the model heard (KEHOACH 1.4, 6.3)."""
    if not board.get("train"):
        return []
    manifest = data_paths()["manifests"] / board["manifest"]
    sha256 = {r["session"]: r["sha256"] for r in csv.DictReader(manifest.open(encoding="utf-8"))}
    if missing := [s for s in board["train"] if s not in sha256]:
        raise ValueError(f"{', '.join(missing)}: learnt by the run, not sessions of {manifest.name}")
    return [{"session": s, "sha256": sha256[s]} for s in board["train"]]


def record(
    branch: str, run: Path, files: list[Deployed], fields: dict, grid_bound: bool = True, board: dict | None = None
) -> tuple[Path, Path]:
    """Write firmware/models/<branch>/meta.json and the branch's row of models.lock.json; files must sit in that
    folder already, and fields go into both. A model that never saw the time grid, as detect, is not grid_bound;
    board names the board sessions a run learnt when its config does not, as learnt_from reads it."""
    folder = MODELS / branch
    for f in files:
        if f.path.parent.resolve() != folder.resolve() or f.kind not in pack_models.KINDS:
            raise ValueError(f"{f.path}: deploy into {folder} as one of {sorted(pack_models.KINDS)}")
    row = (
        {"run": run.name}
        | ({"grid_hash": f"0x{grid.GRID_HASH:08x}"} if grid_bound else {})
        | {
            "files": [{"file": f.path.name, "entry": f.entry, "kind": f.kind, "sha256": sha256(f.path)} for f in files],
            "learnt_from": learnt_from(run, board),
        }
        | fields
    )
    meta = folder / META_FILE
    meta.write_text(json.dumps({"branch": branch} | row, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    lock = json.loads(LOCK.read_text(encoding="utf-8")) if LOCK.is_file() else {"version": LOCK_VERSION, "models": {}}
    lock["models"][branch] = row
    LOCK.write_text(json.dumps(lock, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    refresh_espdl_ops()
    return meta, LOCK


def refresh_espdl_ops() -> None:
    """The esp-dl list made again from the lock just written; what stops it is said, not raised: pack_models refuses
    the image until it is fixed (ADR-0056)."""
    from srpipe.export import espdl_ops

    try:
        print(espdl_ops.refresh())
    except (ValueError, FileNotFoundError) as err:
        print(f"espdl_ops: {err}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("branch")
    parser.add_argument("run", type=Path)
    parser.add_argument("files", nargs="+", help="<entry>:<espdl|norm|units>:<file under firmware/models/<branch>>")
    parser.add_argument("--field", action="append", default=[], metavar="KEY=VALUE")
    args = parser.parse_args(argv)
    files = [Deployed(Path(path), entry, kind) for entry, kind, path in (s.split(":", 2) for s in args.files)]
    fields = dict(item.split("=", 1) for item in args.field)
    for path in record(args.branch, args.run, files, fields):
        print(path)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
