"""A dataset the web froze, copied from MinIO to raw/app/<dataset>/ as the bytes MinIO holds, each file named by its
sha256, with raw/app/<dataset>.tsv beside it for the app layout of screen.yaml (KEHOACH 10.9)."""

from __future__ import annotations

import hashlib
import json
import re
import time
from collections.abc import Callable
from pathlib import Path

from minio import Minio
from minio.error import S3Error

from srworker.catalog import APP, DATASET

MANIFEST_BUCKET = "datasets"
FOLDER = re.compile(r"^[a-z][a-z0-9_]{0,39}_v[1-9][0-9]{0,5}$")
SHA256 = re.compile(r"^[0-9a-f]{64}$")
FIELDS = ("item", "speaker", "role", "source", "text_source", "kind", "wake", "room", "seconds", "text", "words")
MS_PER_S = 1000
MISSING = {"NoSuchKey", "NoSuchBucket"}


class MaterializeError(RuntimeError):
    """The dataset cannot be copied as its manifest says; reason is the job's, the message its log line."""

    def __init__(self, reason: str, message: str) -> None:
        super().__init__(message)
        self.reason = reason


def apps_of(params: list[str]) -> list[tuple[str, str]]:
    """The datasets APP= names, each <name>_v<N>:<manifest sha256>, comma-separated, as the api snapshots them when a
    chain starts (KEHOACH 10.9); anything else is refused before a byte is copied."""
    given = [param.partition("=")[2] for param in params if param.startswith(f"{APP}=")]
    pairs = [part.partition(":") for part in given[0].split(",")] if len(given) == 1 and given[0] else []
    if not pairs or any(not FOLDER.match(folder) or not SHA256.match(sha) for folder, _, sha in pairs):
        raise MaterializeError(
            "PARAMS_INVALID", f"{APP}=<name>_v<N>:<manifest sha256>,... of datasets the web froze, once"
        )
    return [(folder, sha) for folder, _, sha in pairs]


def dataset_of(params: list[str]) -> str:
    """The folder DATASET= names, <name>_v<N>; anything else is refused before a byte is copied."""
    given = [param.partition("=")[2] for param in params if param.startswith(f"{DATASET}=")]
    if len(given) != 1 or not FOLDER.match(given[0]):
        raise MaterializeError("PARAMS_INVALID", f"{DATASET}=<name>_v<N> of a dataset the web froze, once")
    return given[0]


def _object(client: Minio, bucket: str, key: str, reason: str) -> bytes:
    try:
        response = client.get_object(bucket, key)
    except S3Error as error:
        if error.code in MISSING:
            raise MaterializeError(reason, f"{bucket}/{key} is not in MinIO") from error
        raise
    try:
        return response.read()
    finally:
        response.close()
        response.release_conn()


def _flat(text: str) -> str:
    return " ".join(text.split())


def tsv_line(folder: str, item: dict) -> str:
    """One row of raw/app/<dataset>.tsv: tab-separated, no field holding a tab or a line break."""
    words = [[word["startMs"] / MS_PER_S, word["endMs"] / MS_PER_S, _flat(word["word"])] for word in item["words"]]
    fields = (
        f"app/{folder}/{item['file']}",
        item["speaker"],
        item["role"],
        item["source"],
        item["textSource"],
        item.get("kind") or "",
        _flat(item.get("wake") or ""),
        item.get("room") or "",
        f"{item['durationMs'] / MS_PER_S:.3f}",
        _flat(item["text"]),
        json.dumps(words, ensure_ascii=False, separators=(",", ":")),
    )
    return "\t".join(fields) + "\n"


def _write_whole(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    part = path.with_name(path.name + ".part")
    part.write_bytes(data)
    part.replace(path)


def materialize(
    client: Minio,
    folder: str,
    raw_root: Path,
    write: Callable[[str], None],
    keep_going: Callable[[], bool],
    beat_s: float,
    manifest_sha256: str | None = None,
) -> Path | None:
    """Copy every file of the dataset folder its manifest names under raw_root/app/folder/ and write its .tsv; the
    .tsv, or None when keep_going said stop. A file already there at its size is kept: its name is its sha256. With
    manifest_sha256, a manifest of other bytes is refused, as a chain snapshots the one it trains on."""
    held = _object(client, MANIFEST_BUCKET, f"{folder}/manifest.json", "DATASET_MISSING")
    if manifest_sha256 is not None and hashlib.sha256(held).hexdigest() != manifest_sha256:
        raise MaterializeError(
            "SHA256_MISMATCH", f"{MANIFEST_BUCKET}/{folder}/manifest.json differs from the chain's snapshot"
        )
    manifest = json.loads(held)
    items = sorted(manifest["items"], key=lambda one: one["file"])
    root = raw_root / "app" / folder
    copied = kept = 0
    asked = time.monotonic()
    for at, item in enumerate(items, 1):
        if time.monotonic() - asked >= beat_s:
            asked = time.monotonic()
            if not keep_going():
                return None
        path = root / item["file"]
        if path.is_file() and path.stat().st_size == item["bytes"]:
            kept += 1
            continue
        data = _object(client, item["bucket"], item["key"], "OBJECT_MISSING")
        if hashlib.sha256(data).hexdigest() != item["sha256"]:
            raise MaterializeError("SHA256_MISMATCH", f"{item['bucket']}/{item['key']} differs from the manifest")
        _write_whole(path, data)
        copied += 1
        if at % 100 == 0:
            write(f"dataset {folder}: {at}/{len(items)} files\n")
    tsv = raw_root / "app" / f"{folder}.tsv"
    _write_whole(tsv, ("\t".join(FIELDS) + "\n" + "".join(tsv_line(folder, item) for item in items)).encode("utf-8"))
    write(f"dataset {folder}: {len(items)} files under {root}, {copied} copied, {kept} already there\n")
    return tsv
