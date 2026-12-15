"""MinIO for the worker: job logs in numbered chunks the api reads on from, objects a job reads (KEHOACH 10.9)."""

from __future__ import annotations

import hashlib
import io
import json
import logging
import math
import re
import threading
import time
from collections.abc import Callable
from pathlib import Path

import urllib3
from minio import Minio
from minio.error import MinioException, S3Error

from srworker.config import Config

log = logging.getLogger("srworker")

# What a request to MinIO ends with when it does not go through.
STORE_ERRORS = (MinioException, urllib3.exceptions.HTTPError, OSError)
SERVER_FAULT = 500
CONNECT_S = 5.0
READ_S = 60.0
CHUNK_BYTES = 64 * 1024
FLUSH_S = 2.0
DOWNLOAD_CHUNK_BYTES = 1 << 20
MISSING = {"NoSuchKey", "NoSuchBucket"}
# The two lines srpipe.core.logger prints for the web (KEHOACH 10.9); any other shape is only a log line.
PROGRESS = re.compile(r"^PROGRESS (\d+)/(\d+)\s*$")
METRIC_NAME = re.compile(r"^[a-z][a-z0-9_]{0,39}$")
METRICS_MAX = 2000


def refused(error: Exception) -> bool:
    """Whether MinIO answered and said no, so that asking again gives the same; being away or starting is not that."""
    return isinstance(error, S3Error) and error.response.status < SERVER_FAULT


def log_key(job_id: str, chunk: int) -> str:
    return f"jobs/{job_id}/log-{chunk:06d}.txt"


def metrics_key(job_id: str) -> str:
    return f"jobs/{job_id}/metrics.json"


def metric_row(line: str) -> dict[str, float] | None:
    """The row a METRIC line holds, step first; None for any line of another shape."""
    words = line.split()
    if not words or words[0] != "METRIC":
        return None
    row: dict[str, float] = {}
    for word in words[1:]:
        name, sep, value = word.partition("=")
        if not sep or not METRIC_NAME.match(name):
            return None
        try:
            number = int(value) if name == "step" else float(value)
        except ValueError:
            return None
        if not math.isfinite(number):
            return None
        row[name] = number
    return row if "step" in row and len(row) > 1 else None


class Measures:
    """The share done and the rows of measures a job's log reports, the rows kept as jobs/<id>/metrics.json."""

    def __init__(self, minio: Minio, bucket: str, job_id: str) -> None:
        self._client = minio
        self._bucket = bucket
        self._job = job_id
        self._lock = threading.Lock()
        self._changed = False
        self.progress: float | None = None
        self.rows: list[dict[str, float]] = []

    def go_on(self) -> None:
        """Start from the rows this job kept before it was stopped, as a training that goes on adds to them."""
        try:
            kept = json_object(self._client, self._bucket, metrics_key(self._job))
        except (*STORE_ERRORS, ValueError) as error:
            log.warning("the measures job %s kept before are not read, its chart starts here: %s", self._job, error)
            return
        self.rows = kept if isinstance(kept, list) else []

    def read(self, line: str) -> None:
        held = line.strip()
        done = PROGRESS.match(held)
        if done and int(done.group(2)) > 0:
            self.progress = min(1.0, int(done.group(1)) / int(done.group(2)))
            return
        row = metric_row(held)
        if row is None:
            return
        with self._lock:
            self.rows.append(row)
            if len(self.rows) > METRICS_MAX:
                self.rows = self.rows[:-1:2] + self.rows[-1:]
            self._changed = True

    def flush(self) -> None:
        with self._lock:
            if not self._changed:
                return
            body = json.dumps(self.rows, separators=(",", ":")).encode("utf-8")
            self._changed = False
        try:
            self._client.put_object(
                self._bucket, metrics_key(self._job), io.BytesIO(body), len(body), content_type="application/json"
            )
        except STORE_ERRORS:
            # The file is the whole of the rows each time, so the next flush makes up for this one.
            with self._lock:
                self._changed = True


def client(cfg: Config) -> Minio:
    """MinIO with waits short enough that a job's beat is not held up by a web that is away."""
    http = urllib3.PoolManager(
        timeout=urllib3.Timeout(connect=CONNECT_S, read=READ_S), retries=urllib3.Retry(total=2, backoff_factor=0.5)
    )
    return Minio(
        cfg.minio_endpoint, cfg.minio_access_key, cfg.minio_secret_key, secure=cfg.minio_secure, http_client=http
    )


def json_object(minio: Minio, bucket: str, key: str) -> dict | list | None:
    """What one JSON object holds, or None when it is not there."""
    try:
        response = minio.get_object(bucket, key)
    except S3Error as error:
        if error.code in MISSING:
            return None
        raise
    try:
        return json.loads(response.read())
    finally:
        response.close()
        response.release_conn()


def download(minio: Minio, bucket: str, key: str, path: Path) -> str | None:
    """Copy one object to path a chunk at a time, never whole in memory; its sha256, or None when it is not there."""
    try:
        response = minio.get_object(bucket, key)
    except S3Error as error:
        if error.code in MISSING:
            return None
        raise
    digest = hashlib.sha256()
    try:
        with path.open("wb") as sink:
            for chunk in response.stream(DOWNLOAD_CHUNK_BYTES):
                digest.update(chunk)
                sink.write(chunk)
    finally:
        response.close()
        response.release_conn()
    return digest.hexdigest()


class LogSink:
    """Collects a job's output lines and puts them on MinIO a chunk at a time; written to by one reader thread. Lines
    MinIO could not take are held and go with the next ones. A job taken up again writes on after its earlier chunks."""

    def __init__(self, cfg: Config, job_id: str, minio: Minio | None = None, chunks: int = 0) -> None:
        self._client = minio or client(cfg)
        self._bucket = cfg.log_bucket
        self._job = job_id
        self._held = bytearray()
        self._lock = threading.Lock()
        self._put = threading.Lock()
        self._since = time.monotonic()
        self._failed: Exception | None = None
        self.chunks = chunks

    def write(self, line: str) -> None:
        with self._lock:
            self._held += line.encode("utf-8", errors="replace")
            due = len(self._held) >= CHUNK_BYTES or time.monotonic() - self._since >= FLUSH_S
        if due:
            self.flush()

    def flush(self) -> bool:
        """Put the lines held as one chunk; False while MinIO does not take them."""
        # One put at a time, so chunks land in order and `chunks` counts only those already readable.
        with self._put:
            with self._lock:
                self._since = time.monotonic()
                if not self._held:
                    return True
                body = bytes(self._held)
            try:
                self._client.put_object(
                    self._bucket,
                    log_key(self._job, self.chunks),
                    io.BytesIO(body),
                    len(body),
                    content_type="text/plain; charset=utf-8",
                )
            except STORE_ERRORS as error:
                if self._failed is None:
                    log.warning("MinIO does not take the log of job %s, its lines wait: %s", self._job, error)
                self._failed = error
                return False
            with self._lock:
                del self._held[: len(body)]
            self._failed = None
            self.chunks += 1
            return True

    def drain(self, wait_s: float, waiting: Callable[[], bool]) -> None:
        """Put what is held, again every wait_s until MinIO takes it, refuses it, or waiting says no."""
        while not self.flush() and not refused(self._failed) and waiting():
            time.sleep(wait_s)
