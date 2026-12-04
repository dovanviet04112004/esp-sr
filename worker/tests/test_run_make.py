"""A make goal in its own process group: its output, its exit code, and a cancel that reaches its children."""

from __future__ import annotations

import os
import subprocess
import time
from pathlib import Path

from srworker import run_make

MAKEFILE = """ok:
\t@echo hello
\t@echo world
fail:
\t@echo nope; exit 3
slow:
	@python3 slow.py
env:
\t@python3 -c "import os; print(os.environ.get('VIRTUAL_ENV', '-'), os.environ.get('WORKER_MINIO_SECRET_KEY', '-'))"
"""


# The python under make that a cancel must reach: it notes the signal as a training run saves its state.
SLOW = """import pathlib, signal, sys, time
signal.signal(signal.SIGINT, lambda *_: (pathlib.Path("interrupted").write_text("yes"), sys.exit(130)))
print("started", flush=True)
time.sleep(60)
"""


def setup(tmp_path: Path) -> list[str]:
    (tmp_path / "Makefile").write_text(MAKEFILE)
    (tmp_path / "slow.py").write_text(SLOW)
    return []


def test_a_goal_that_ends_well_gives_its_lines_and_exit_zero(tmp_path: Path) -> None:
    lines = setup(tmp_path)
    outcome = run_make.run(["make", "ok"], tmp_path, os.environ, lines.append, lambda: True, 0.05, 5)
    assert outcome == run_make.Outcome(0, False)
    assert [line.strip() for line in lines] == ["hello", "world"]


def test_a_failing_goal_reports_its_exit_code(tmp_path: Path) -> None:
    lines = setup(tmp_path)
    outcome = run_make.run(["make", "fail"], tmp_path, os.environ, lines.append, lambda: True, 0.05, 5)
    assert outcome.exit_code != 0 and not outcome.cancelled


def test_a_cancel_interrupts_the_python_under_make_not_only_make(tmp_path: Path) -> None:
    lines = setup(tmp_path)
    started = time.monotonic()
    outcome = run_make.run(
        ["make", "slow"],
        tmp_path,
        os.environ,
        lines.append,
        lambda: not any("started" in one for one in lines),
        0.1,
        10,
    )
    assert outcome.cancelled and outcome.exit_code != 0
    assert (tmp_path / "interrupted").read_text() == "yes", "the child got SIGINT and could save its state"
    assert time.monotonic() - started < 10


def test_a_goal_gets_the_machines_python_not_the_workers_and_no_worker_settings(tmp_path: Path) -> None:
    lines = setup(tmp_path)
    venv = tmp_path / "venv"
    (venv / "bin").mkdir(parents=True)
    (venv / "bin" / "python3").write_text("#!/bin/sh\necho worker-venv\n")
    (venv / "bin" / "python3").chmod(0o755)
    env = {
        **os.environ,
        "PATH": f"{venv / 'bin'}{os.pathsep}{os.environ['PATH']}",
        "VIRTUAL_ENV": str(venv),
        "WORKER_MINIO_SECRET_KEY": "secret",
    }
    unfiltered = subprocess.run(
        ["make", "-s", "env"], cwd=tmp_path, env=env, capture_output=True, text=True, check=True
    )
    assert unfiltered.stdout.strip() == "worker-venv", "negative control: the fake venv is first on PATH"
    outcome = run_make.run(["make", "env"], tmp_path, env, lines.append, lambda: True, 0.05, 5)
    assert outcome == run_make.Outcome(0, False)
    assert [line.strip() for line in lines] == ["- -"]


LADDER = """rows:
  float: {unit_error_rate: 0.36, best_right: 170/209}
  kl: {calibration: kl, threshold_permille: 790, val_recall: 0.91, int16_ops: []}
"""


def test_a_ladder_gives_its_rows_with_the_float_reference_not_choosable(tmp_path: Path) -> None:
    (tmp_path / "int8").mkdir()
    (tmp_path / "int8" / "ladder.yaml").write_text(LADDER)
    chips = {"default": "esp32s3", "int8_dirs": {"esp32s3": "int8", "esp32s31": "int8_esp32s31"}}
    rows = run_make.ladder_rows([f"RUN={tmp_path}", "ROW=kl"], chips)
    assert rows == [
        {"row": "float", "choosable": False, "figures": {"unit_error_rate": 0.36, "best_right": "170/209"}},
        {"row": "kl", "choosable": True, "figures": {"threshold_permille": 790, "val_recall": 0.91}},
    ]
    assert run_make.ladder_rows([f"RUN={tmp_path}", "SRPIPE_CHIP=esp32s31"], chips) == [], "S31 rows: int8_esp32s31"
    assert run_make.ladder_rows(["ROW=kl"], chips) == []


def test_new_runs_are_told_apart_from_old_ones(tmp_path: Path) -> None:
    (tmp_path / "ml/artifacts/wake/runs/old").mkdir(parents=True)
    before = run_make.runs(tmp_path)
    (tmp_path / "ml/artifacts/wake/runs/new").mkdir(parents=True)
    assert sorted(run_make.runs(tmp_path) - before) == ["wake/runs/new"]
