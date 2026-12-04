"""Every environment variable the worker reads, read once at start (KEHOACH 4.12)."""

from __future__ import annotations

import os
import socket
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
REQUIRED = ("WORKER_DATABASE_URL", "WORKER_MINIO_ENDPOINT", "WORKER_MINIO_ACCESS_KEY", "WORKER_MINIO_SECRET_KEY")
TRUE = {"1", "true", "yes"}


class ConfigError(RuntimeError):
    """A variable the worker cannot start without is missing or malformed."""


@dataclass(frozen=True)
class Config:
    database_url: str
    minio_endpoint: str
    minio_access_key: str
    minio_secret_key: str
    minio_secure: bool
    log_bucket: str
    name: str
    gpu: bool
    repo_root: Path
    poll_s: float
    beat_s: float
    cancel_grace_s: float


def _seconds(env: Mapping[str, str], key: str, default: float) -> float:
    raw = env.get(key, "")
    try:
        value = float(raw) if raw else default
    except ValueError as error:
        raise ConfigError(f"{key} must be a number of seconds, not {raw!r}") from error
    if value <= 0:
        raise ConfigError(f"{key} must be above zero")
    return value


def load(env: Mapping[str, str] = os.environ) -> Config:
    """The worker's settings; a missing one stops it at once with the variable named."""
    missing = [key for key in REQUIRED if not env.get(key)]
    if missing:
        raise ConfigError(f"set {', '.join(missing)} in worker/.env (see worker/.env.example)")
    return Config(
        database_url=env["WORKER_DATABASE_URL"],
        minio_endpoint=env["WORKER_MINIO_ENDPOINT"],
        minio_access_key=env["WORKER_MINIO_ACCESS_KEY"],
        minio_secret_key=env["WORKER_MINIO_SECRET_KEY"],
        minio_secure=env.get("WORKER_MINIO_SECURE", "").lower() in TRUE,
        log_bucket=env.get("WORKER_LOG_BUCKET", "logs"),
        name=env.get("WORKER_NAME") or socket.gethostname(),
        gpu=env.get("WORKER_GPU", "").lower() in TRUE,
        repo_root=Path(env.get("WORKER_REPO_ROOT") or REPO_ROOT),
        poll_s=_seconds(env, "WORKER_POLL_S", 5.0),
        beat_s=_seconds(env, "WORKER_BEAT_S", 5.0),
        cancel_grace_s=_seconds(env, "WORKER_CANCEL_GRACE_S", 60.0),
    )
