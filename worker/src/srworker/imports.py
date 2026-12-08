"""A corpus imported on the web: its zip unpacked into raw/import/<name>/ ahead of import-screen, and the screening
table sent back to the imports bucket after it, for the api to read (KEHOACH 10.9)."""

from __future__ import annotations

import re
from collections.abc import Callable
from pathlib import Path

from minio import Minio

from srworker.fetch import FetchError, Hub, fetch
from srworker.storage import download, json_object
from srworker.unzip import UnzipError, extract

IMPORT_BUCKET = "imports"
IMPORT = "IMPORT"
NAME = re.compile(r"^[a-z0-9_]{2,40}$")
REPORT_TYPE = "text/tab-separated-values"


class ImportCorpusError(RuntimeError):
    """The corpus cannot be put where import-screen reads it, or its table sent; reason is the job's."""

    def __init__(self, reason: str, message: str) -> None:
        super().__init__(message)
        self.reason = reason


def name_of(params: list[str]) -> str:
    """The corpus IMPORT= names, once and as a folder name; anything else is refused before a byte is copied."""
    given = [param.partition("=")[2] for param in params if param.startswith(f"{IMPORT}=")]
    if len(given) != 1 or not NAME.match(given[0]):
        raise ImportCorpusError("PARAMS_INVALID", f"{IMPORT}=<name> of an import made on the web, once")
    return given[0]


def prepare(
    client: Minio,
    params: list[str],
    raw_root: Path,
    write: Callable[[str], None],
    hub: Hub,
    keep_going: Callable[[], bool],
    beat_s: float,
) -> Path | None:
    """Put the import's corpus in raw_root/import/<name>/ unless the folder is there already: its uploaded zip unpacked,
    or its outside source fetched; a corpus with neither must have been copied there by hand. None once told to stop."""
    name = name_of(params)
    folder = raw_root / "import" / name
    if folder.is_dir():
        write(f"import {name}: {folder} is there already, read as it is\n")
        return folder
    manifest = json_object(client, IMPORT_BUCKET, f"{name}.json")
    if manifest is None:
        raise ImportCorpusError("IMPORT_MISSING", f"import {name} has no upload and {folder} is not there")
    folder.parent.mkdir(parents=True, exist_ok=True)
    if "fetch" in manifest:
        try:
            fetched = fetch(hub, manifest["fetch"], int(manifest["maxBytes"]), folder, write, keep_going, beat_s)
        except FetchError as error:
            raise ImportCorpusError(error.reason, str(error)) from error
        return folder if fetched else None
    folder.parent.mkdir(parents=True, exist_ok=True)
    zipped = folder.with_name(f".{name}.zip.part")
    try:
        write(f"import {name}: downloading {manifest['sizeBytes']} bytes\n")
        digest = download(client, IMPORT_BUCKET, manifest["key"], zipped)
        if digest is None:
            raise ImportCorpusError("OBJECT_MISSING", f"{IMPORT_BUCKET}/{manifest['key']} is not in MinIO")
        if digest != manifest["sha256"]:
            raise ImportCorpusError("SHA256_MISMATCH", f"{manifest['key']} differs from its manifest")
        unpacked = extract(zipped, folder, int(manifest["unpackedBytes"]))
    except UnzipError as error:
        raise ImportCorpusError(error.reason, str(error)) from error
    finally:
        zipped.unlink(missing_ok=True)
    write(f"import {name}: {unpacked} bytes unpacked under {folder}\n")
    return folder


def publish(client: Minio, params: list[str], interim_root: Path, write: Callable[[str], None]) -> None:
    """Send the table import-screen wrote to imports/<name>/report.tsv, where the api reads it once."""
    name = name_of(params)
    table = interim_root / "screen" / "import" / f"{name}.tsv"
    if not table.is_file():
        raise ImportCorpusError("IMPORT_REPORT_MISSING", f"import-screen left no {table}")
    client.fput_object(IMPORT_BUCKET, f"{name}/report.tsv", str(table), content_type=REPORT_TYPE)
    write(f"import {name}: screening table sent to {IMPORT_BUCKET}/{name}/report.tsv\n")
