"""Job logs on MinIO, kept as numbered chunks so the api can read on from where it stopped (KEHOACH 10.9)."""

from __future__ import annotations

import io
import threading
import time

from minio import Minio

from srworker.config import Config

CHUNK_BYTES = 64 * 1024
FLUSH_S = 2.0


def log_key(job_id: str, chunk: int) -> str:
    return f"jobs/{job_id}/log-{chunk:06d}.txt"


def client(cfg: Config) -> Minio:
    return Minio(cfg.minio_endpoint, cfg.minio_access_key, cfg.minio_secret_key, secure=cfg.minio_secure)


class LogSink:
    """Collects a job's output lines and puts them on MinIO a chunk at a time; written to by one reader thread."""

    def __init__(self, cfg: Config, job_id: str, minio: Minio | None = None) -> None:
        self._client = minio or client(cfg)
        self._bucket = cfg.log_bucket
        self._job = job_id
        self._held = bytearray()
        self._lock = threading.Lock()
        self._put = threading.Lock()
        self._since = time.monotonic()
        self.chunks = 0

    def write(self, line: str) -> None:
        with self._lock:
            self._held += line.encode("utf-8", errors="replace")
            due = len(self._held) >= CHUNK_BYTES or time.monotonic() - self._since >= FLUSH_S
        if due:
            self.flush()

    def flush(self) -> None:
        # One put at a time, so chunks land in order and `chunks` counts only those already readable.
        with self._put:
            with self._lock:
                if not self._held:
                    return
                body, self._held = bytes(self._held), bytearray()
                self._since = time.monotonic()
            self._client.put_object(
                self._bucket,
                log_key(self._job, self.chunks),
                io.BytesIO(body),
                len(body),
                content_type="text/plain; charset=utf-8",
            )
            self.chunks += 1
