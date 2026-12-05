"""A detect package uploaded on the web, fetched under interim/detect/<name>/ ahead of detect-import (KEHOACH 10.9)."""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Callable
from pathlib import Path

from minio import Minio
from minio.error import S3Error

from srworker.unzip import UnzipError, extract

PACKAGE_BUCKET = "models"
PACKAGE_PREFIX = "packages/detect"
MARKER = ".package.json"
NAME = re.compile(r"^[a-z0-9_]{2,40}$")
# One SET= value carries every --set of srpipe's detect tasks, space-separated, as the Makefile splits it.
CHOSEN = re.compile(r"(?:^|\s)package=detect/(\S+)")
MISSING = {"NoSuchKey", "NoSuchBucket"}
CHUNK_BYTES = 1 << 20


class PackageError(RuntimeError):
    """The package cannot be put where detect-import reads it; reason is the job's, the message its log line."""

    def __init__(self, reason: str, message: str) -> None:
        super().__init__(message)
        self.reason = reason


def chosen(params: list[str]) -> str | None:
    """The package SET= names as package=detect/<name>, or None when the job reads detect.yaml's own."""
    for param in params:
        name, _, value = param.partition("=")
        if name != "SET":
            continue
        found = CHOSEN.search(value)
        if found:
            if not NAME.match(found.group(1)):
                raise PackageError("PARAMS_INVALID", f"package=detect/{found.group(1)} is no package name")
            return found.group(1)
    return None


def _manifest(client: Minio, name: str) -> dict | None:
    try:
        response = client.get_object(PACKAGE_BUCKET, f"{PACKAGE_PREFIX}/{name}.json")
    except S3Error as error:
        if error.code in MISSING:
            return None
        raise
    try:
        return json.loads(response.read())
    finally:
        response.close()
        response.release_conn()


def _download(client: Minio, key: str, path: Path) -> str:
    digest = hashlib.sha256()
    try:
        response = client.get_object(PACKAGE_BUCKET, key)
    except S3Error as error:
        if error.code in MISSING:
            raise PackageError("OBJECT_MISSING", f"{PACKAGE_BUCKET}/{key} is not in MinIO") from error
        raise
    try:
        with path.open("wb") as sink:
            for chunk in response.stream(CHUNK_BYTES):
                digest.update(chunk)
                sink.write(chunk)
    finally:
        response.close()
        response.release_conn()
    return digest.hexdigest()


def fetch(client: Minio, params: list[str], interim_root: Path, write: Callable[[str], None]) -> Path | None:
    """Put the uploaded package the job's SET= names under interim_root/detect/<name>/; the folder, or None when the job
    names none. A package with no manifest must already be there, as a folder placed by hand; one unpacked before at the
    manifest's sha256 is kept as it is."""
    name = chosen(params)
    if name is None:
        return None
    folder = interim_root / "detect" / name
    manifest = _manifest(client, name)
    if manifest is None:
        if folder.is_dir():
            write(f"package {name}: no upload of that name, the folder already under interim/ is read\n")
            return folder
        raise PackageError("PACKAGE_MISSING", f"package {name} was never uploaded and {folder} is not there")
    marker = folder / MARKER
    if marker.is_file() and json.loads(marker.read_text(encoding="utf-8")).get("sha256") == manifest["sha256"]:
        write(f"package {name}: already unpacked at sha256 {manifest['sha256'][:12]}\n")
        return folder
    if folder.exists():
        raise PackageError(
            "PACKAGE_CONFLICT", f"{folder} holds something other than the upload of that name; move it away"
        )
    folder.parent.mkdir(parents=True, exist_ok=True)
    zipped = folder.with_name(f".{name}.zip.part")
    try:
        write(f"package {name}: downloading {manifest['sizeBytes']} bytes\n")
        if _download(client, manifest["key"], zipped) != manifest["sha256"]:
            raise PackageError("SHA256_MISMATCH", f"{manifest['key']} differs from its manifest")
        unpacked = extract(zipped, folder, int(manifest["unpackedBytes"]))
    except UnzipError as error:
        raise PackageError(error.reason, str(error)) from error
    finally:
        zipped.unlink(missing_ok=True)
    marker.write_text(json.dumps({"sha256": manifest["sha256"], "key": manifest["key"]}) + "\n", encoding="utf-8")
    write(f"package {name}: {unpacked} bytes unpacked under {folder}\n")
    return folder
