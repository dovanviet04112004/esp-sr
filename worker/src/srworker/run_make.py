"""One make goal in a process group of its own; a cancel is SIGINT to the whole group, as Ctrl-C (KEHOACH 4.4.2)."""

from __future__ import annotations

import os
import signal
import subprocess
import threading
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from pathlib import Path

RUNS = "ml/artifacts/*/runs/*"
# A job runs as make typed at a terminal: the worker's own make, if any, must not pass on its level or flags.
OUTER_MAKE = {"MAKEFLAGS", "MAKELEVEL", "MFLAGS", "MAKEOVERRIDES", "MAKE_TERMOUT", "MAKE_TERMERR"}


@dataclass(frozen=True)
class Outcome:
    exit_code: int
    cancelled: bool


def runs(repo: Path) -> set[str]:
    """Run folders under ml/artifacts, relative to it, to tell which ones a job made."""
    return {str(path.relative_to(repo / "ml" / "artifacts")) for path in repo.glob(RUNS) if path.is_dir()}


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
        env={key: value for key, value in env.items() if key not in OUTER_MAKE},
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
    reader.join()
    return Outcome(child.returncode, cancelled)
