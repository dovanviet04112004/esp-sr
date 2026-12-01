"""The files under the data root that server.yaml's splits, board simulations and board sessions read, and the runs
under ml/artifacts that the simulations read, so that the company training server holds every input of the chain
(KEHOACH 4.4.2). Run: python -m srpipe.scenes.inputs [--send [--dry-run]]"""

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
from srpipe.scenes import device, swift_pitch

SERVER = CONFIGS / "common" / "server.yaml"
LIST = "server_inputs.txt"  # under cache/: one path a line, from the data root
RUNS_LIST = "server_runs.txt"  # under cache/: one run folder a line, from ml/artifacts
DESTINATION = "SRPIPE_SERVER_DATA"  # rsync's target, the server's data root
RUNS_DESTINATION = "SRPIPE_SERVER_ARTIFACTS"  # rsync's target, the server's ml/artifacts
ARTIFACTS = ML_ROOT / "artifacts"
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


def run_inputs(spec: dict) -> set[str]:
    """The runs under ml/artifacts that spec's simulations read: the pitch ladder whose int8 row gives pitch dims."""
    runs = {swift_pitch.int8_run(load_device(Path(name)).get("pitch")) for name in spec.get("simulations", [])}
    missing = sorted(str(run) for run in runs if run and not run.is_dir())
    if missing:
        raise FileNotFoundError(f"{missing[0]}: a simulation reads this run, absent from ml/artifacts")
    return {str(run.relative_to(ARTIFACTS)) for run in runs if run}


def destination(name: str, env: dict[str, str]) -> str:
    """Where server-data sends one kind of input: the variable name of the environment, else of ml/.env."""
    target = env.get(name) or read_dotenv(ML_ROOT / ".env").get(name)
    if not target:
        raise SystemExit(f"{name} is not set: put the server's folder for it (user@host:/path) in ml/.env")
    return target


def rsync(listing: Path, source: Path, target: str, dry_run: bool) -> int:
    """Copy listing's paths from source to target, folders whole, keeping their paths from source."""
    command = ["rsync", "-a", "-r", "--partial", "--files-from", str(listing), f"{source}/", f"{target}/"]
    command += ["--dry-run", "--stats"] if dry_run else ["--info=progress2"]
    return subprocess.run(command, check=False).returncode


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--send", action="store_true", help=f"rsync the lists to {DESTINATION} and {RUNS_DESTINATION}")
    parser.add_argument("--dry-run", action="store_true", help="with --send, show what rsync would copy")
    args = parser.parse_args(argv)
    paths = data_paths()
    root = paths["raw"].parent
    index = data_index(root)
    spec = load_yaml(SERVER)
    found, missing = inputs(spec, paths, index)
    if missing:
        print(f"{len(missing)} split items hold no file, the first: {missing[0]}", file=sys.stderr)
        return 1
    listing, runs_listing = paths["cache"] / LIST, paths["cache"] / RUNS_LIST
    listing.parent.mkdir(parents=True, exist_ok=True)
    listing.write_text("".join(f"{p}\n" for p in sorted(found)), encoding="utf-8")
    runs = run_inputs(spec)
    runs_listing.write_text("".join(f"{r}\n" for r in sorted(runs)), encoding="utf-8")
    total = sum(index.get(p, 0) for p in found)
    print(f"{listing}: {len(found)} files, {total / GIB:.2f} GiB", flush=True)
    print(f"{runs_listing}: {', '.join(sorted(runs)) or 'none'}", flush=True)
    if not args.send:
        return 0
    env = dict(os.environ)
    sent = rsync(listing, root, destination(DESTINATION, env), args.dry_run)
    return sent or rsync(runs_listing, ARTIFACTS, destination(RUNS_DESTINATION, env), args.dry_run)


if __name__ == "__main__":
    sys.exit(main())
