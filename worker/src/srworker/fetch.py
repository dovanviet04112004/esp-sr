"""A corpus fetched from outside for a FETCH import (KEHOACH 10.9): a Hugging Face dataset at a pinned commit, each file
checked against the hash the Hub keeps, or a zip at an https URL checked against its sha256 and unpacked; either lands
in raw/import/<name>/ only once whole, with raw/import/<name>.fetch.json naming every file and its sha256. A zip's host,
and every host it redirects to, must resolve to public addresses alone, and the connection goes to the address checked
(KEHOACH 10.14)."""

from __future__ import annotations

import fnmatch
import hashlib
import http.client
import ipaddress
import json
import re
import socket
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass, field
from http.client import HTTPResponse
from pathlib import Path
from typing import Any

from srworker.unzip import UnzipError, extract

CHUNK_BYTES = 1 << 20
COMMIT = re.compile(r"^[0-9a-f]{40}$")
SHA256 = re.compile(r"^[0-9a-f]{64}$")
REPO = re.compile(r"^[A-Za-z0-9][\w.-]{0,95}/[\w.-]{1,96}$")
NEXT_PAGE = re.compile(r'<([^>]+)>;\s*rel="next"')
COMMIT_HEADER = "X-Repo-Commit"
DENIED = {401, 403}
PROGRESS_FILES = 50


class FetchError(RuntimeError):
    """The corpus cannot be fetched as its manifest pins it; reason is the job's, the message its log line."""

    def __init__(self, reason: str, message: str) -> None:
        super().__init__(message)
        self.reason = reason


@dataclass(frozen=True)
class Hub:
    """Where the Hub answers and the token a gated dataset needs; the token goes to the Hub's own host alone."""

    endpoint: str
    token: str | None = field(repr=False)
    timeout_s: float


@dataclass(frozen=True)
class Remote:
    path: str
    size: int
    sha256: str | None  # an LFS file's: the Hub keeps the sha256 of its content
    blob: str  # the git blob sha1 of a file kept in git itself


def _host(url: str) -> str:
    return urllib.parse.urlsplit(url).netloc


class _SameHostAuth(urllib.request.HTTPRedirectHandler):
    """Follow a redirect, but drop the token when it leads off the Hub's host, as to its CDN."""

    def redirect_request(
        self, req: urllib.request.Request, fp: Any, code: int, msg: str, headers: Any, newurl: str
    ) -> urllib.request.Request | None:
        redirected = super().redirect_request(req, fp, code, msg, headers, newurl)
        if redirected is not None and _host(newurl) != _host(req.full_url):
            redirected.remove_header("Authorization")
        return redirected


def _is_public(address: str) -> bool:
    ip = ipaddress.ip_address(address)
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    return ip.is_global and not ip.is_multicast


def _public_addresses(host: str, port: int) -> list[str]:
    """The addresses host resolves to, refused when any of them lies off the public internet."""
    try:
        addresses = list(dict.fromkeys(info[4][0] for info in socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)))
    except socket.gaierror as error:
        raise FetchError("FETCH_FAILED", f"{host}: {error}") from error
    inner = [one for one in addresses if not _is_public(one)] or ([] if addresses else ["nothing"])
    if inner:
        raise FetchError("FETCH_BLOCKED", f"{host} resolves to {inner[0]}, not a public address")
    return addresses


def _connect_public(address: tuple[str, int], timeout: float | None, source_address: Any = None) -> socket.socket:
    host, port = address
    failed: OSError | None = None
    for checked in _public_addresses(host, port):
        try:
            return socket.create_connection((checked, port), timeout, source_address)
        except OSError as error:
            failed = error
    raise failed or OSError(f"{host}: no address")


class _PublicHTTPSConnection(http.client.HTTPSConnection):
    """Connects to the address just checked, so a second lookup cannot swap in an inner one; TLS still checks the
    name."""

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self._create_connection = _connect_public


class _PublicHTTPSHandler(urllib.request.HTTPSHandler):
    def https_open(self, req: urllib.request.Request) -> HTTPResponse:
        return self.do_open(_PublicHTTPSConnection, req, context=self._context)


class _HttpsOnlyRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(
        self, req: urllib.request.Request, fp: Any, code: int, msg: str, headers: Any, newurl: str
    ) -> urllib.request.Request | None:
        if urllib.parse.urlsplit(newurl).scheme != "https":
            raise FetchError("FETCH_BLOCKED", f"{req.full_url} redirects to {newurl}, which is not https")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


_HUB_OPENER = urllib.request.build_opener(_SameHostAuth)
# No proxy: one would resolve the host itself, out of reach of the public-address check.
_PUBLIC_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}), _PublicHTTPSHandler, _HttpsOnlyRedirect)


def _open(url: str, hub: Hub | None, timeout_s: float) -> HTTPResponse:
    """url's answer; without a hub, through the opener that reaches public https addresses alone."""
    request = urllib.request.Request(url, headers={"User-Agent": "esp-sr-worker"})
    if hub is not None and hub.token and _host(url) == _host(hub.endpoint):
        request.add_header("Authorization", f"Bearer {hub.token}")
    try:
        return (_HUB_OPENER if hub is not None else _PUBLIC_OPENER).open(request, timeout=timeout_s)
    except urllib.error.HTTPError as error:
        if error.code in DENIED:
            denied = f"{url}: {error.code}; a gated dataset needs HF_TOKEN in worker/.env"
            raise FetchError("FETCH_DENIED", denied) from error
        if error.code == 404:
            raise FetchError("REVISION_NOT_FOUND", f"{url}: 404, no such dataset, commit or file") from error
        raise FetchError("FETCH_FAILED", f"{url}: {error.code} {error.reason}") from error
    except (urllib.error.URLError, TimeoutError, OSError) as error:
        raise FetchError("FETCH_FAILED", f"{url}: {error}") from error


def remote_files(hub: Hub, repo: str, revision: str) -> list[Remote]:
    """Every file of a Hub dataset at one commit, read page by page from its tree."""
    url = f"{hub.endpoint}/api/datasets/{repo}/tree/{revision}?recursive=true"
    files: list[Remote] = []
    while url:
        with _open(url, hub, hub.timeout_s) as answer:
            entries = json.load(answer)
            following = NEXT_PAGE.search(answer.headers.get("Link", "") or "")
        for entry in entries:
            if entry.get("type") == "file":
                lfs = entry.get("lfs") or {}
                files.append(Remote(entry["path"], int(entry["size"]), lfs.get("oid"), entry["oid"]))
        url = following.group(1) if following else ""
    return sorted(files, key=lambda one: one.path)


def wanted(files: list[Remote], include: str | None) -> list[Remote]:
    """The files the import asks for: those matching one of include's comma-separated patterns, else every file."""
    patterns = [one.strip() for one in (include or "").split(",") if one.strip()]
    return [one for one in files if not patterns or any(fnmatch.fnmatchcase(one.path, p) for p in patterns)]


def _hashes(path: Path, size: int) -> tuple[str, str]:
    sha256, blob = hashlib.sha256(), hashlib.sha1(f"blob {size}\0".encode())
    with path.open("rb") as f:
        while chunk := f.read(CHUNK_BYTES):
            sha256.update(chunk)
            blob.update(chunk)
    return sha256.hexdigest(), blob.hexdigest()


def _matches(remote: Remote, sha256: str, blob: str) -> bool:
    return sha256 == remote.sha256 if remote.sha256 else blob == remote.blob


class Beat:
    """Asks keep_going at most every beat_s, as materialize does: each ask writes the job's log and heartbeat."""

    def __init__(self, keep_going: Callable[[], bool], beat_s: float) -> None:
        self.keep_going, self.beat_s, self.asked = keep_going, beat_s, time.monotonic()

    def going(self) -> bool:
        if time.monotonic() - self.asked < self.beat_s:
            return True
        self.asked = time.monotonic()
        return self.keep_going()


def _download(url: str, hub: Hub | None, timeout_s: float, target: Path, beat: Beat, limit_bytes: int) -> str | None:
    """Stream url into target, stopping past limit_bytes; the commit the Hub answered from, blank when the answer names
    none, None once told to stop."""
    target.parent.mkdir(parents=True, exist_ok=True)
    written = 0
    with _open(url, hub, timeout_s) as answer, target.open("wb") as sink:
        commit = answer.headers.get(COMMIT_HEADER, "")
        while chunk := answer.read(CHUNK_BYTES):
            written += len(chunk)
            if written > limit_bytes:
                raise FetchError("FETCH_TOO_LARGE", f"{url}: more than {limit_bytes} bytes")
            sink.write(chunk)
            if not beat.going():
                return None
    return commit


def fetch_hub(
    hub: Hub,
    source: dict,
    max_bytes: int,
    folder: Path,
    write: Callable[[str], None],
    keep_going: Callable[[], bool],
    beat_s: float,
) -> list[dict] | None:
    """Every wanted file of the dataset at the pinned commit into folder, through folder's .part twin; each file's
    path, size and sha256, or None once told to stop. A file whole in the twin is kept, so a cancelled fetch goes on."""
    repo, revision = source["repo"], source["revision"]
    if not REPO.match(repo) or not COMMIT.match(revision):
        raise FetchError("PARAMS_INVALID", f"{repo}@{revision}: a dataset id and a commit of 40 hex characters")
    files = wanted(remote_files(hub, repo, revision), source.get("include"))
    total = sum(one.size for one in files)
    if not files:
        raise FetchError("FETCH_EMPTY", f"{repo}@{revision} has no file matching {source.get('include')!r}")
    if total > max_bytes:
        raise FetchError("FETCH_TOO_LARGE", f"{repo}@{revision}: {total} bytes in {len(files)} files, past {max_bytes}")
    write(f"fetch {repo}@{revision[:12]}: {len(files)} files, {total} bytes\n")
    part = folder.with_name(f".{folder.name}.part")
    beat = Beat(keep_going, beat_s)
    listed = []
    for k, remote in enumerate(files, 1):
        target = part / remote.path
        held = _hashes(target, remote.size) if target.is_file() and target.stat().st_size == remote.size else None
        if held and _matches(remote, *held):
            listed.append({"path": remote.path, "bytes": remote.size, "sha256": held[0]})
            continue
        quoted = urllib.parse.quote(remote.path)
        url = f"{hub.endpoint}/datasets/{repo}/resolve/{revision}/{quoted}"
        commit = _download(url, hub, hub.timeout_s, target, beat, remote.size)
        if commit is None or not beat.going():
            return None
        if commit and commit != revision:
            raise FetchError("REVISION_MISMATCH", f"{remote.path}: the Hub answered from {commit}, not {revision}")
        sha256, blob = _hashes(target, remote.size)
        if target.stat().st_size != remote.size or not _matches(remote, sha256, blob):
            target.unlink()
            raise FetchError("SHA256_MISMATCH", f"{remote.path} differs from the hash the Hub keeps for it")
        listed.append({"path": remote.path, "bytes": remote.size, "sha256": sha256})
        if k % PROGRESS_FILES == 0:
            write(f"fetch {repo}: {k}/{len(files)} files\n")
    part.rename(folder)
    return listed


def fetch_zip(
    source: dict,
    max_bytes: int,
    folder: Path,
    timeout_s: float,
    write: Callable[[str], None],
    keep_going: Callable[[], bool],
    beat_s: float,
) -> list[dict] | None:
    """The zip at an https URL, checked against its sha256 and unpacked into folder; the zip's entry, or None once told
    to stop."""
    url, pinned = source["url"], source["sha256"]
    if urllib.parse.urlsplit(url).scheme != "https" or not SHA256.match(pinned):
        raise FetchError("PARAMS_INVALID", f"{url}: an https URL and the sha256 of its file")
    zipped = folder.with_name(f".{folder.name}.zip.part")
    try:
        write(f"fetch {url}\n")
        if _download(url, None, timeout_s, zipped, Beat(keep_going, beat_s), max_bytes) is None:
            return None
        sha256 = hashlib.sha256()
        with zipped.open("rb") as f:
            while chunk := f.read(CHUNK_BYTES):
                sha256.update(chunk)
        if sha256.hexdigest() != pinned:
            raise FetchError("SHA256_MISMATCH", f"{url} differs from the sha256 the import pins")
        size = zipped.stat().st_size
        unpacked = extract(zipped, folder, max_bytes)
    except UnzipError as error:
        raise FetchError(error.reason, str(error)) from error
    finally:
        zipped.unlink(missing_ok=True)
    write(f"fetch {url}: {size} bytes, {unpacked} unpacked\n")
    return [{"path": urllib.parse.urlsplit(url).path.rsplit("/", 1)[-1], "bytes": size, "sha256": pinned}]


def fetch(
    hub: Hub,
    source: dict,
    max_bytes: int,
    folder: Path,
    write: Callable[[str], None],
    keep_going: Callable[[], bool],
    beat_s: float,
) -> bool:
    """Fetch source into folder and write folder's .fetch.json beside it; False once told to stop."""
    if "repo" in source:
        files = fetch_hub(hub, source, max_bytes, folder, write, keep_going, beat_s)
    else:
        files = fetch_zip(source, max_bytes, folder, hub.timeout_s, write, keep_going, beat_s)
    if files is None:
        return False
    record = {"source": source, "files": files}
    folder.with_name(f"{folder.name}.fetch.json").write_text(json.dumps(record, ensure_ascii=False, indent=1) + "\n")
    return True
