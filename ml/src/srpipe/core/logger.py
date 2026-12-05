"""One logging format for every script, to the console and optionally into a run directory."""

from __future__ import annotations

import logging
import math
import re
from numbers import Integral, Real
from pathlib import Path

FORMAT = "%(asctime)s %(levelname)s %(name)s: %(message)s"


def row_line(row: dict[str, float]) -> str:
    """A row of a training history as key value pairs: counts as they are, measures to four significant digits."""
    return " ".join(f"{k} {v}" if isinstance(v, Integral) else f"{k} {v:.4g}" for k, v in row.items())


# The worker reads these two lines out of a job's log (KEHOACH 10.9); a name it would refuse is left out here.
METRIC_NAME = re.compile(r"^[a-z][a-z0-9_]{0,39}$")


def progress_line(done: int, total: int) -> str:
    """How far a goal is, as the web's progress bar reads it."""
    return f"PROGRESS {done}/{total}"


def metric_line(row: dict[str, float]) -> str:
    """A training history row as one row of the job's measures: its step, then every finite number it holds."""
    values = (
        f"{name}={value:.6g}"
        for name, value in row.items()
        if name != "step" and METRIC_NAME.match(name) and isinstance(value, Real) and math.isfinite(value)
    )
    return " ".join([f"METRIC step={int(row['step'])}", *values])


def get_logger(name: str, run_dir: Path | None = None) -> logging.Logger:
    logger = logging.getLogger(name)
    if logger.handlers:
        return logger
    logger.setLevel(logging.INFO)
    console = logging.StreamHandler()
    console.setFormatter(logging.Formatter(FORMAT))
    logger.addHandler(console)
    if run_dir is not None:
        file_handler = logging.FileHandler(run_dir / "log.txt", encoding="utf-8")
        file_handler.setFormatter(logging.Formatter(FORMAT))
        logger.addHandler(file_handler)
    return logger
