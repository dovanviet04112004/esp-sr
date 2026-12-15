"""Every environment variable the worker reads, read once at start (KEHOACH 4.12)."""

from __future__ import annotations

import hashlib
import os
import re
import socket
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path

import yaml

from srworker.fetch import Hub

REPO_ROOT = Path(__file__).resolve().parents[3]
REQUIRED = ("WORKER_DATABASE_URL", "WORKER_MINIO_ENDPOINT", "WORKER_MINIO_ACCESS_KEY", "WORKER_MINIO_SECRET_KEY")
API_REQUIRED = ("WORKER_API_URL", "WORKER_API_TOKEN")
TOKEN = re.compile(r"^[0-9a-f]{64}$")
TRUE = {"1", "true", "yes"}
DATA_ROOT_ENV = "SRPIPE_DATA_ROOT"
ML_PATHS = Path("ml/configs/common/paths.yaml")
HUB_ENDPOINT = "https://huggingface.co"


class ConfigError(RuntimeError):
    """A variable the worker cannot start without is missing or malformed."""


@dataclass(frozen=True)
class Api:
    """Where the api answers and this machine's release token, which never reaches a job (KEHOACH 10.10)."""

    url: str
    token: str = field(repr=False)


@dataclass(frozen=True)
class Config:
    database_url: str
    minio_endpoint: str
    minio_access_key: str
    minio_secret_key: str
    minio_secure: bool
    log_bucket: str
    raw_root: Path
    interim_root: Path
    name: str
    gpu: bool
    repo_root: Path
    poll_s: float
    beat_s: float
    cancel_grace_s: float
    api: Api
    hub: Hub


def _seconds(env: Mapping[str, str], key: str, default: float) -> float:
    raw = env.get(key, "")
    try:
        value = float(raw) if raw else default
    except ValueError as error:
        raise ConfigError(f"{key} must be a number of seconds, not {raw!r}") from error
    if value <= 0:
        raise ConfigError(f"{key} must be above zero")
    return value


def _dotenv(path: Path) -> dict[str, str]:
    if not path.is_file():
        return {}
    pairs = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        key, sep, value = line.strip().partition("=")
        if sep and key and not key.startswith("#"):
            pairs[key.strip()] = value.strip()
    return pairs


def _data_path(repo: Path, key: str, env: Mapping[str, str]) -> Path:
    paths = yaml.safe_load((repo / ML_PATHS).read_text(encoding="utf-8"))
    ml = repo / "ml"
    data_root = Path(env.get(DATA_ROOT_ENV) or _dotenv(ml / ".env").get(DATA_ROOT_ENV) or paths["data_root"])
    data_root = data_root if data_root.is_absolute() else ml / data_root
    held = Path(str(paths[key]).replace("{data_root}", str(data_root)))
    return held if held.is_absolute() else ml / held


def raw_root(repo: Path, env: Mapping[str, str] = os.environ) -> Path:
    """raw/ under the data root as srpipe.core.config.data_paths finds it, where a job's make reads its corpora:
    SRPIPE_DATA_ROOT of the environment, else of ml/.env, else data_root of paths.yaml, relative to ml/."""
    return _data_path(repo, "raw", env)


def interim_root(repo: Path, env: Mapping[str, str] = os.environ) -> Path:
    """interim/ under the same data root, where detect-import reads a package (KEHOACH 3.18, 10.9)."""
    return _data_path(repo, "interim", env)


def stale_locks(repo: Path, listing: Path) -> list[str]:
    """The lock files of repo that are not those the image's libraries were installed from, which listing names the way
    sha256sum does (worker/Dockerfile)."""
    built = [line.split(maxsplit=1) for line in listing.read_text(encoding="utf-8").splitlines() if line]
    return [name for sha, name in built if hashlib.sha256((repo / name).read_bytes()).hexdigest() != sha]


def machine_name(env: Mapping[str, str] = os.environ) -> str:
    """How this machine shows in the Worker table, and the name its release token stands for."""
    return env.get("WORKER_NAME") or socket.gethostname()


def own_token(env: Mapping[str, str] = os.environ) -> str | None:
    """This machine's release token when worker/.env holds one; one of another shape stops at once."""
    token = env.get("WORKER_API_TOKEN") or None
    if token is not None and not TOKEN.match(token):
        raise ConfigError("WORKER_API_TOKEN must be the 64 hex characters make release-token wrote")
    return token


def load_api(env: Mapping[str, str] = os.environ) -> Api:
    """The api and this machine's release token, for the worker and make release alike; malformed stops at once."""
    missing = [key for key in API_REQUIRED if not env.get(key)]
    if missing:
        raise ConfigError(
            f"set {', '.join(missing)} in worker/.env (see worker/.env.example; make release-token writes the token)"
        )
    url = env["WORKER_API_URL"].rstrip("/")
    if not url.startswith(("http://", "https://")):
        raise ConfigError("WORKER_API_URL is the api's address with its /api prefix, such as http://127.0.0.1:8080/api")
    return Api(url, own_token(env) or "")


def load(env: Mapping[str, str] = os.environ) -> Config:
    """The worker's settings; a missing one stops it at once with the variable named."""
    missing = [key for key in REQUIRED if not env.get(key)]
    if missing:
        raise ConfigError(f"set {', '.join(missing)} in worker/.env (see worker/.env.example)")
    repo = Path(env.get("WORKER_REPO_ROOT") or REPO_ROOT)
    # Only the image names its locks: a host's uv installs what the repo asks for as it goes (KEHOACH 10.13).
    stale = stale_locks(repo, Path(env["WORKER_LOCKS"])) if env.get("WORKER_LOCKS") else []
    if stale:
        raise ConfigError(f"{', '.join(stale)} changed since this image was built: run make worker-up")
    return Config(
        database_url=env["WORKER_DATABASE_URL"],
        minio_endpoint=env["WORKER_MINIO_ENDPOINT"],
        minio_access_key=env["WORKER_MINIO_ACCESS_KEY"],
        minio_secret_key=env["WORKER_MINIO_SECRET_KEY"],
        minio_secure=env.get("WORKER_MINIO_SECURE", "").lower() in TRUE,
        log_bucket=env.get("WORKER_LOG_BUCKET", "logs"),
        raw_root=raw_root(repo, env),
        interim_root=interim_root(repo, env),
        name=machine_name(env),
        gpu=env.get("WORKER_GPU", "").lower() in TRUE,
        repo_root=repo,
        poll_s=_seconds(env, "WORKER_POLL_S", 5.0),
        beat_s=_seconds(env, "WORKER_BEAT_S", 5.0),
        cancel_grace_s=_seconds(env, "WORKER_CANCEL_GRACE_S", 60.0),
        api=load_api(env),
        hub=Hub(
            endpoint=(env.get("WORKER_HF_ENDPOINT") or HUB_ENDPOINT).rstrip("/"),
            token=env.get("WORKER_HF_TOKEN") or None,
            timeout_s=_seconds(env, "WORKER_FETCH_TIMEOUT_S", 60.0),
        ),
    )
