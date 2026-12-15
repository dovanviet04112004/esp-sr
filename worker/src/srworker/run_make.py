"""One make goal in a process group of its own; a cancel is SIGINT to the whole group, as Ctrl-C (KEHOACH 4.4.2)."""

from __future__ import annotations

import contextlib
import os
import signal
import subprocess
import threading
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from pathlib import Path

import yaml

RUNS = "ml/artifacts/*/runs/*"
# A job runs as make typed at a terminal: the worker's make, uv virtualenv and WORKER_ settings stay out.
OUTER = {
    "MAKEFLAGS",
    "MAKELEVEL",
    "MFLAGS",
    "MAKEOVERRIDES",
    "MAKE_TERMOUT",
    "MAKE_TERMERR",
    "UV",
    "UV_RUN_RECURSION_DEPTH",
    "VIRTUAL_ENV",
}
OWN_PREFIX = "WORKER_"


@dataclass(frozen=True)
class Outcome:
    exit_code: int
    cancelled: bool


def runs(repo: Path) -> set[str]:
    """Run folders under ml/artifacts, relative to it, to tell which ones a job made."""
    return {str(path.relative_to(repo / "ml" / "artifacts")) for path in repo.glob(RUNS) if path.is_dir()}


def run_made(repo: Path, made: list[str]) -> str | None:
    """The one run a chain's step made, as an absolute path for RUN=; None when it made none or several."""
    return str(repo / "ml" / "artifacts" / made[0]) if len(made) == 1 else None


def run_saved(repo: Path, made: list[str], state: str) -> str | None:
    """The one run a training made and has saved its state in, as an absolute path; None when there is none."""
    run = run_made(repo, made)
    return run if run and (Path(run) / state).is_file() else None


def ladder_rows(params: list[str], chips: dict) -> list[dict]:
    """The int8 rows a PTQ step wrote under its RUN=, in its chip's int8 folder of chip.yaml; a row with a
    calibration is one a person may pick, the float row is the reference beside them (KEHOACH 10.9)."""
    given = dict(param.split("=", 1) for param in params if "=" in param)
    run = given.get("RUN")
    folder = chips["int8_dirs"].get(given.get("SRPIPE_CHIP", chips["default"]))
    if not run or not folder:
        return []
    ladder = Path(run) / folder / "ladder.yaml"
    if not ladder.is_file():
        return []
    rows = (yaml.safe_load(ladder.read_text(encoding="utf-8")) or {}).get("rows") or {}
    return [
        {
            "row": name,
            "choosable": "calibration" in figures,
            "figures": {
                key: value
                for key, value in figures.items()
                if key != "calibration" and isinstance(value, (int, float, str)) and not isinstance(value, bool)
            },
        }
        for name, figures in rows.items()
        if isinstance(figures, dict)
    ]


def job_env(env: Mapping[str, str]) -> dict[str, str]:
    """The machine's environment for a job: no outer make, no worker virtualenv on PATH, no WORKER_ settings."""
    kept = {key: value for key, value in env.items() if key not in OUTER and not key.startswith(OWN_PREFIX)}
    venv = env.get("VIRTUAL_ENV")
    if venv and "PATH" in kept:
        own_bin = os.path.normpath(os.path.join(venv, "bin"))
        kept["PATH"] = os.pathsep.join(
            part for part in kept["PATH"].split(os.pathsep) if os.path.normpath(part) != own_bin
        )
    return kept


def run(
    argv: list[str],
    cwd: Path,
    env: Mapping[str, str],
    write: Callable[[str], None],
    keep_going: Callable[[], bool],
    beat_s: float,
    grace_s: float,
) -> Outcome:
    """Run argv to its end; keep_going is asked each beat, and False interrupts the group, killed after grace_s."""
    # A new session makes the job its own process group, so make's Python children get the signal too.
    child = subprocess.Popen(
        argv,
        cwd=cwd,
        env=job_env(env),
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        start_new_session=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        bufsize=1,
    )
    reader = threading.Thread(target=lambda: [write(line) for line in child.stdout], daemon=True)
    reader.start()
    cancelled = False
    asked_at: float | None = None
    while child.poll() is None:
        time.sleep(beat_s)
        if child.poll() is not None:
            break
        if not cancelled and not keep_going():
            cancelled = True
            asked_at = time.monotonic()
            os.killpg(child.pid, signal.SIGINT)
        elif cancelled and asked_at is not None and time.monotonic() - asked_at > grace_s:
            os.killpg(child.pid, signal.SIGKILL)
    reader.join(grace_s)
    if reader.is_alive():
        # Something the job left behind holds its output open: nothing of a job outlives it.
        with contextlib.suppress(ProcessLookupError):
            os.killpg(child.pid, signal.SIGKILL)
        reader.join(grace_s)
    return Outcome(child.returncode, cancelled)
