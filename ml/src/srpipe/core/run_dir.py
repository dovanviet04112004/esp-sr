"""One directory per run with everything needed to reproduce it (KEHOACH 4.4, CLAUDE.md 4.3)."""

from __future__ import annotations

import hashlib
import itertools
import platform
import signal
import subprocess
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from datetime import date
from importlib import metadata
from pathlib import Path
from typing import Any

import yaml

from srpipe.core.config import chip, chip_is_default

TRACKED_PACKAGES = ("numpy", "scipy", "soundfile", "pyroomacoustics", "torch", "esp-ppq")


def config_hash(cfg: dict[str, Any]) -> str:
    canonical = yaml.safe_dump(cfg, sort_keys=True, allow_unicode=True)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:6]


def git_sha(repo: Path) -> str:
    try:
        sha = subprocess.run(
            ["git", "-C", str(repo), "rev-parse", "--short=7", "HEAD"], capture_output=True, text=True, check=True
        ).stdout.strip()
        dirty = subprocess.run(["git", "-C", str(repo), "status", "--porcelain"], capture_output=True, text=True)
        return sha + ("-dirty" if dirty.stdout.strip() else "")
    except (OSError, subprocess.CalledProcessError):
        return "nogit"


def environment_text() -> str:
    lines = [f"python {platform.python_version()}", f"platform {platform.platform()}"]
    for name in TRACKED_PACKAGES:
        try:
            lines.append(f"{name} {metadata.version(name)}")
        except metadata.PackageNotFoundError:
            continue
    return "\n".join(lines) + "\n"


def split_lock(split_files: list[Path]) -> str:
    return "".join(f"{hashlib.sha256(p.read_bytes()).hexdigest()}  {p.name}\n" for p in sorted(split_files))


def first_free(runs: Path, name: str) -> Path:
    """Make the first folder of name, name_2, name_3 ... that is not there yet."""
    for count in itertools.count(1):
        run = runs / (name if count == 1 else f"{name}_{count}")
        try:
            run.mkdir(parents=True)
            return run
        except FileExistsError:
            continue


def create_run_dir(
    artifacts: Path,
    branch: str,
    cfg: dict[str, Any],
    split_files: list[Path] | None = None,
    today: date | None = None,
    repo: Path | None = None,
) -> Path:
    """Make artifacts/<branch>/runs/<date>_<gitsha>_<cfghash>/ holding the resolved config, split lock and env, with _2,
    _3 and so on for the same training again that day; a chip other than chip.yaml's default goes into the config, so
    its runs never share a name with the S3's."""
    if not chip_is_default():
        cfg = {**cfg, "chip": chip()["name"]}
    stamp = (today or date.today()).strftime("%Y%m%d")
    sha = git_sha(repo or Path(__file__).resolve().parents[4])
    run = first_free(artifacts / branch / "runs", f"{stamp}_{sha}_{config_hash(cfg)}")
    (run / "config.resolved.yaml").write_text(yaml.safe_dump(cfg, sort_keys=True, allow_unicode=True), "utf-8")
    (run / "split.lock").write_text(split_lock(split_files or []), "utf-8")
    (run / "env.txt").write_text(environment_text(), "utf-8")
    return run


@contextmanager
def pause_asked() -> Iterator[Callable[[], bool]]:
    """Whether Ctrl-C or SIGTERM came since entering: a loop inside pauses at its next step, not part way through
    one; the handlers before are back on leaving."""
    asked = []
    before = {s: signal.signal(s, lambda signum, frame: asked.append(signum)) for s in (signal.SIGINT, signal.SIGTERM)}
    try:
        yield lambda: bool(asked)
    finally:
        for s, handler in before.items():
            signal.signal(s, handler)
