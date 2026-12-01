"""The files under the data root that server.yaml's splits, board simulations and board sessions read, so that the
company training server holds every input of the chain (KEHOACH 4.4.2).
Run: python -m srpipe.scenes.inputs [--send [--dry-run]]"""

from __future__ import annotations

import argparse
import csv
import os
import subprocess
import sys
from pathlib import Path

from srpipe.core import screen, splits
from srpipe.core.audio_io import SPANS_DIR
from srpipe.core.config import CONFIGS, ML_ROOT, data_paths, load_device, load_yaml, read_dotenv
from srpipe.scenes import device

SERVER = CONFIGS / "common" / "server.yaml"
LIST = "server_inputs.txt"  # under cache/: one path a line, from the data root
DESTINATION = "SRPIPE_SERVER_DATA"  # rsync's target, the server's data root
INDEXED = ("raw", "interim")  # the input tiers; processed/ is built on the server
GIB = 2**30


def data_index(root: Path) -> dict[str, int]:
    """Every file of the input tiers by its path from the data root, with its size, from one find: stating each file
    over the network drive the data root sits on takes many minutes."""
    listing = subprocess.run(
        ["find", *INDEXED, "-type", "f", "-printf", "%p\t%s\n"], cwd=root, capture_output=True, text=True, check=True
    )
    return {path: int(size) for path, _, size in (line.rpartition("\t") for line in listing.stdout.splitlines())}


def item_file(item: str, origin: str, index: dict[str, int]) -> str | None:
    """The file a split row's item reads, from the data root: under the root its origin names, else among the spans
    decoded once; None when neither holds it."""
    name = item.partition("@")[0].partition("#")[0]
    if origin not in device.ROOT_OF:
        raise ValueError(f"{item}: origin {origin} names no root under the data root")
    for path in (f"{device.ROOT_OF[origin]}/{name}", f"{SPANS_DIR.as_posix()}/{name}"):
        if path in index:
            return path
    return None


def split_inputs(folder: Path, index: dict[str, int]) -> tuple[set[str], list[str]]:
    """The files of every item of a split folder's files, and the items no file holds."""
    found, missing = set(), []
    for listing in sorted(folder.glob("*.txt")):
        for row in splits.read_split(listing):
            path = item_file(row.item, row.origin, index)
            if path:
                found.add(path)
            else:
                missing.append(row.item)
    return found, missing


def pool_inputs(device_cfg: dict, paths: dict[str, Path]) -> set[str]:
    """Every noise file a board simulation may draw, as device.noise_files lists them: lacking one, a build differs."""
    rejected = set(screen.rejected(paths["interim"]))
    return {f"raw/{name}" for pool in device.noise_files(device_cfg, paths["raw"], rejected) for name in pool}


def under(prefix: str, index: dict[str, int]) -> set[str]:
    """The file prefix names, or every file under it, from the index; an absent one is an error."""
    found = {prefix} if prefix in index else {p for p in index if p.startswith(prefix.rstrip("/") + "/")}
    if not found:
        raise FileNotFoundError(f"{prefix}: nothing under the data root")
    return found


def board_inputs(manifest: Path, index: dict[str, int]) -> set[str]:
    """Every file of every session folder a board manifest lists."""
    with manifest.open(encoding="utf-8", newline="") as f:
        rows = list(csv.DictReader(f))
    return {path for row in rows for path in under(f"raw/device/{row['board']}/{row['session']}", index)}


def inputs(spec: dict, paths: dict[str, Path], index: dict[str, int]) -> tuple[set[str], list[str]]:
    """Every input spec names, by its path from the data root, and the split items no file holds."""
    found, missing = set(), []
    for name in spec.get("folders", []):
        found |= under(name, index)
    for name in spec.get("splits", []):
        files, lost = split_inputs(paths["splits"] / name, index)
        found |= files
        missing += lost
    for name in spec.get("simulations", []):
        found |= pool_inputs(load_device(Path(name)), paths)
    for name in spec.get("boards", []):
        found |= board_inputs(paths["manifests"] / name, index)
    return found, missing


def destination(env: dict[str, str]) -> str:
    """Where server-data sends the inputs: SRPIPE_SERVER_DATA of the environment, else of ml/.env."""
    target = env.get(DESTINATION) or read_dotenv(ML_ROOT / ".env").get(DESTINATION)
    if not target:
        raise SystemExit(f"{DESTINATION} is not set: put the server's data root (user@host:/path) in ml/.env")
    return target


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--send", action="store_true", help=f"rsync the listed files to {DESTINATION}")
    parser.add_argument("--dry-run", action="store_true", help="with --send, show what rsync would copy")
    args = parser.parse_args(argv)
    paths = data_paths()
    root = paths["raw"].parent
    index = data_index(root)
    found, missing = inputs(load_yaml(SERVER), paths, index)
    if missing:
        print(f"{len(missing)} split items hold no file, the first: {missing[0]}", file=sys.stderr)
        return 1
    listing = paths["cache"] / LIST
    listing.parent.mkdir(parents=True, exist_ok=True)
    listing.write_text("".join(f"{p}\n" for p in sorted(found)), encoding="utf-8")
    total = sum(index.get(p, 0) for p in found)
    print(f"{listing}: {len(found)} files, {total / GIB:.2f} GiB", flush=True)
    if not args.send:
        return 0
    target = destination(dict(os.environ))
    command = ["rsync", "-a", "--partial", "--files-from", str(listing), f"{root}/", f"{target}/"]
    command += ["--dry-run", "--stats"] if args.dry_run else ["--info=progress2"]
    return subprocess.run(command, check=False).returncode


if __name__ == "__main__":
    sys.exit(main())
