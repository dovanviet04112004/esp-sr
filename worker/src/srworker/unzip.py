"""A zip unpacked where a job reads it, refusing what could land outside the folder or fill the disk (KEHOACH 10.9)."""

from __future__ import annotations

import re
import shutil
import stat
import zipfile
from pathlib import Path, PurePosixPath

CHUNK_BYTES = 1 << 20
WINDOWS_DRIVE = re.compile(r"^[A-Za-z]:")
ENCRYPTED = 0x1
ATTR_SHIFT = 16


class UnzipError(RuntimeError):
    """The zip cannot be unpacked safely; reason is the job's, the message its log line."""

    def __init__(self, reason: str, message: str) -> None:
        super().__init__(message)
        self.reason = reason


def _checked(info: zipfile.ZipInfo) -> PurePosixPath:
    name = info.filename
    path = PurePosixPath(name)
    if name.startswith("/") or WINDOWS_DRIVE.match(name) or "\\" in name or ".." in path.parts:
        raise UnzipError("ZIP_UNSAFE", f"{name} would land outside the folder")
    if info.flag_bits & ENCRYPTED:
        raise UnzipError("ZIP_UNSAFE", f"{name} is encrypted")
    if stat.S_ISLNK(info.external_attr >> ATTR_SHIFT):
        raise UnzipError("ZIP_UNSAFE", f"{name} is a link")
    return path


def extract(zip_path: Path, dest: Path, max_bytes: int) -> int:
    """Unpack zip_path into dest through dest.part, which takes dest's place only when every member is out; the bytes
    unpacked. dest must not exist yet: a folder already there is someone's data, never overwritten."""
    if dest.exists():
        raise UnzipError("ZIP_TARGET_TAKEN", f"{dest} already exists")
    part = dest.with_name(f".{dest.name}.part")
    if part.exists():
        shutil.rmtree(part)
    try:
        with zipfile.ZipFile(zip_path) as archive:
            infos = archive.infolist()
            paths = [_checked(info) for info in infos]
            total = sum(info.file_size for info in infos)
            if total > max_bytes:
                raise UnzipError("ZIP_UNSAFE", f"{total} bytes unpacked, past {max_bytes}")
            written = 0
            for info, path in zip(infos, paths, strict=True):
                target = part.joinpath(*path.parts)
                if info.is_dir():
                    target.mkdir(parents=True, exist_ok=True)
                    continue
                target.parent.mkdir(parents=True, exist_ok=True)
                with archive.open(info) as source, target.open("wb") as sink:
                    while chunk := source.read(CHUNK_BYTES):
                        written += len(chunk)
                        if written > max_bytes:
                            raise UnzipError("ZIP_UNSAFE", f"members inflate past {max_bytes} bytes")
                        sink.write(chunk)
    except zipfile.BadZipFile as error:
        shutil.rmtree(part, ignore_errors=True)
        raise UnzipError("ZIP_CORRUPT", f"{zip_path.name}: {error}") from error
    except BaseException:
        shutil.rmtree(part, ignore_errors=True)
        raise
    part.rename(dest)
    return written
