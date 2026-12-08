"""A FETCH import: a Hub dataset at a pinned commit, each file checked against the Hub's hash, the token kept to the
Hub's own host, a cancelled fetch taken up again; a zip at a URL checked against its sha256 (KEHOACH 10.9) and kept off
inner addresses (KEHOACH 10.14)."""

from __future__ import annotations

import hashlib
import io
import json
import socket
import threading
import urllib.request
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest
from srworker import fetch as fetch_module
from srworker.fetch import FetchError, Hub, fetch

REPO = "chu/kho_thu"
COMMIT = "a" * 40
TOKEN = "hf_test_token"
FILES = {
    "README.md": (b"# kho thu\n", False),
    "data/train-0.parquet": (b"PAR1" + b"0" * 3000 + b"PAR1", True),
    "data/train-1.parquet": (b"PAR1" + b"1" * 2000 + b"PAR1", True),
}
PAGE = 2


def git_blob(data: bytes) -> str:
    return hashlib.sha1(f"blob {len(data)}\0".encode() + data).hexdigest()


class FakeHub:
    """The Hub's tree and resolve routes on one host, its LFS files redirected to a CDN on another host."""

    def __init__(self, gated: bool = False, tampered: str | None = None) -> None:
        self.gated, self.tampered = gated, tampered
        self.seen: list[tuple[str, str | None]] = []
        hub = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args: object) -> None:
                pass

            def do_GET(self) -> None:
                auth = self.headers.get("Authorization")
                hub.seen.append((self.path, auth))
                if hub.gated and self.server is hub.server and auth != f"Bearer {TOKEN}":
                    return self.answer(401, b"{}")
                tree = f"/api/datasets/{REPO}/tree/"
                resolve = f"/datasets/{REPO}/resolve/{COMMIT}/"
                if self.path.startswith(tree):
                    if not self.path.startswith(f"{tree}{COMMIT}?"):
                        return self.answer(404, b"{}")
                    return self.tree_page()
                if self.path.startswith(resolve):
                    path = self.path.removeprefix(resolve)
                    data, lfs = FILES[path]
                    if lfs:
                        self.send_response(302)
                        self.send_header("Location", f"http://localhost:{hub.cdn.server_port}/cdn/{path}")
                        self.send_header("X-Repo-Commit", COMMIT)
                        self.end_headers()
                        return None
                    return self.answer(200, data, {"X-Repo-Commit": COMMIT})
                if self.path.startswith("/cdn/"):
                    path = self.path.removeprefix("/cdn/")
                    data = FILES[path][0]
                    return self.answer(200, b"X" + data[1:] if path == hub.tampered else data)
                return self.answer(404, b"{}")

            def tree_page(self) -> None:
                page = int(self.path.partition("cursor=")[2] or 0)
                entries = [
                    {"type": "file", "path": path, "size": len(data), "oid": git_blob(data)}
                    | ({"lfs": {"oid": hashlib.sha256(data).hexdigest(), "size": len(data)}} if lfs else {})
                    for path, (data, lfs) in sorted(FILES.items())
                ]
                entries.insert(1, {"type": "directory", "path": "data", "oid": "0" * 40, "size": 0})
                chunk = entries[page * PAGE : (page + 1) * PAGE]
                more = (page + 1) * PAGE < len(entries)
                following = f"{hub.endpoint}/api/datasets/{REPO}/tree/{COMMIT}?recursive=true&cursor={page + 1}"
                link = {"Link": f'<{following}>; rel="next"'}
                self.answer(200, json.dumps(chunk).encode(), link if more else {})

            def answer(self, code: int, body: bytes, headers: dict[str, str] | None = None) -> None:
                self.send_response(code)
                for key, value in (headers or {}).items():
                    self.send_header(key, value)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.cdn = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.endpoint = f"http://127.0.0.1:{self.server.server_port}"
        for one in (self.server, self.cdn):
            threading.Thread(target=one.serve_forever, daemon=True).start()

    def close(self) -> None:
        for one in (self.server, self.cdn):
            one.shutdown()
            one.server_close()


@pytest.fixture
def hub():
    held: list[FakeHub] = []

    def make(**kwargs: object) -> FakeHub:
        held.append(FakeHub(**kwargs))
        return held[-1]

    yield make
    for one in held:
        one.close()


def source(include: str | None = "data/*") -> dict:
    return {"repo": REPO, "revision": COMMIT, "include": include}


def test_a_dataset_lands_at_its_commit_each_file_checked_and_the_token_kept_to_the_hub(hub, tmp_path: Path) -> None:
    fake = hub(gated=True)
    folder = tmp_path / "import" / "kho"
    assert fetch(Hub(fake.endpoint, TOKEN, 5.0), source(), 1 << 20, folder, print, lambda: True, 60.0)
    assert sorted(str(p.relative_to(folder)) for p in folder.rglob("*") if p.is_file()) == [
        "data/train-0.parquet",
        "data/train-1.parquet",
    ], "only the files the pattern asks for"
    assert (folder / "data" / "train-1.parquet").read_bytes() == FILES["data/train-1.parquet"][0]
    record = json.loads((tmp_path / "import" / "kho.fetch.json").read_text())
    assert record["source"] == source()
    assert [one["sha256"] for one in record["files"]] == [
        hashlib.sha256(FILES[path][0]).hexdigest() for path in ("data/train-0.parquet", "data/train-1.parquet")
    ]
    assert sum("cursor=1" in path for path, _ in fake.seen) == 1, "the tree is read page by page"
    cdn = [auth for path, auth in fake.seen if path.startswith("/cdn/")]
    assert cdn and all(auth is None for auth in cdn), "the token never leaves the Hub's host"
    assert all(auth == f"Bearer {TOKEN}" for path, auth in fake.seen if not path.startswith("/cdn/"))


def test_a_file_unlike_its_hash_an_unknown_commit_a_gated_set_and_too_many_bytes_each_stop_the_fetch(
    hub, tmp_path: Path
) -> None:
    cases = [
        (hub(tampered="data/train-1.parquet"), source(), None, 1 << 20, "SHA256_MISMATCH"),
        (hub(), source() | {"revision": "b" * 40}, None, 1 << 20, "REVISION_NOT_FOUND"),
        (hub(gated=True), source(), None, 1 << 20, "FETCH_DENIED"),
        (hub(), source(), None, 1000, "FETCH_TOO_LARGE"),
        (hub(), source("nothing/*"), None, 1 << 20, "FETCH_EMPTY"),
        (hub(), source() | {"revision": "main"}, None, 1 << 20, "PARAMS_INVALID"),
    ]
    for k, (fake, asked, token, max_bytes, reason) in enumerate(cases):
        folder = tmp_path / str(k) / "kho"
        with pytest.raises(FetchError) as stopped:
            fetch(Hub(fake.endpoint, token, 5.0), asked, max_bytes, folder, print, lambda: True, 60.0)
        assert stopped.value.reason == reason
        assert not folder.exists(), f"{reason}: nothing half fetched is read"


def test_a_cancelled_fetch_stops_between_files_and_goes_on_from_what_it_had(hub, tmp_path: Path) -> None:
    fake = hub()
    folder = tmp_path / "kho"
    answers = iter([False])
    assert not fetch(Hub(fake.endpoint, None, 5.0), source(), 1 << 20, folder, print, lambda: next(answers, True), 0.0)
    assert not folder.exists()
    fetched = [path for path, _ in fake.seen if path.startswith("/cdn/")]
    assert fetched == ["/cdn/data/train-0.parquet"]
    assert fetch(Hub(fake.endpoint, None, 5.0), source(), 1 << 20, folder, print, lambda: True, 60.0)
    fetched = [path for path, _ in fake.seen if path.startswith("/cdn/")]
    assert fetched == ["/cdn/data/train-0.parquet", "/cdn/data/train-1.parquet"], "the whole file is not fetched again"


class Answer(io.BytesIO):
    """A URL's answer as _open gives it, headers naming no commit."""

    def __init__(self, data: bytes) -> None:
        super().__init__(data)
        self.headers: dict[str, str] = {}


def test_a_zip_at_a_url_is_checked_against_its_sha256_and_unpacked(tmp_path: Path, monkeypatch) -> None:
    held = io.BytesIO()
    with zipfile.ZipFile(held, "w") as archive:
        archive.writestr("data/a.wav", b"RIFF")
        archive.writestr("data/a.txt", "xin chào")
    data = held.getvalue()
    monkeypatch.setattr(fetch_module, "_open", lambda url, hub, timeout_s: Answer(data))
    asked = {"url": "https://kho.example/vlsp.zip", "sha256": hashlib.sha256(data).hexdigest()}
    hub_cfg = Hub("https://hub.invalid", None, 5.0)
    with pytest.raises(FetchError) as differs:
        fetch(hub_cfg, asked | {"sha256": "0" * 64}, 1 << 20, tmp_path / "a" / "kho", print, lambda: True, 60.0)
    assert differs.value.reason == "SHA256_MISMATCH"
    with pytest.raises(FetchError) as plain:
        plain_link = asked | {"url": "http://kho.example/vlsp.zip"}
        fetch(hub_cfg, plain_link, 1 << 20, tmp_path / "b" / "kho", print, lambda: True, 60.0)
    assert plain.value.reason == "PARAMS_INVALID", "an http link could be swapped on the way"
    folder = tmp_path / "c" / "kho"
    assert fetch(hub_cfg, asked, 1 << 20, folder, print, lambda: True, 60.0)
    assert (folder / "data" / "a.txt").read_text() == "xin chào"
    assert json.loads((tmp_path / "c" / "kho.fetch.json").read_text())["files"][0]["sha256"] == asked["sha256"]


def test_a_zip_bigger_than_the_import_allows_stops_while_it_downloads(tmp_path: Path, monkeypatch) -> None:
    data = b"PK" + b"0" * 4096
    monkeypatch.setattr(fetch_module, "_open", lambda url, hub, timeout_s: Answer(data))
    asked = {"url": "https://kho.example/vlsp.zip", "sha256": hashlib.sha256(data).hexdigest()}
    folder = tmp_path / "kho"
    with pytest.raises(FetchError) as large:
        fetch(Hub("https://hub.invalid", None, 5.0), asked, 1024, folder, print, lambda: True, 60.0)
    assert large.value.reason == "FETCH_TOO_LARGE"
    assert not list(tmp_path.iterdir()), "the partial zip is removed"


def resolving_to(address: str):
    family = socket.AF_INET6 if ":" in address else socket.AF_INET
    return lambda host, port, **kwargs: [(family, socket.SOCK_STREAM, 6, "", (address, port))]


@pytest.mark.parametrize(
    "address", ["127.0.0.1", "10.1.2.3", "192.168.40.6", "169.254.169.254", "100.64.0.1", "::1", "::ffff:127.0.0.1"]
)
def test_a_zip_host_resolving_to_an_inner_address_is_blocked_before_connecting(address: str, monkeypatch) -> None:
    monkeypatch.setattr(fetch_module.socket, "getaddrinfo", resolving_to(address))
    monkeypatch.setattr(fetch_module.socket, "create_connection", lambda *a, **k: pytest.fail("connected"))
    with pytest.raises(FetchError) as blocked:
        fetch_module._open("https://kho.example/vlsp.zip", None, 5.0)
    assert blocked.value.reason == "FETCH_BLOCKED"


def test_a_public_address_is_the_one_connected_to(monkeypatch) -> None:
    monkeypatch.setattr(fetch_module.socket, "getaddrinfo", resolving_to("93.184.216.34"))
    reached = []

    def connect(address, *args, **kwargs):
        reached.append(address)
        raise ConnectionRefusedError("stand-in")

    monkeypatch.setattr(fetch_module.socket, "create_connection", connect)
    with pytest.raises(FetchError) as failed:
        fetch_module._open("https://kho.example/vlsp.zip", None, 5.0)
    assert failed.value.reason == "FETCH_FAILED"
    assert reached == [("93.184.216.34", 443)]


def test_a_literal_inner_address_and_a_redirect_off_https_are_blocked() -> None:
    with pytest.raises(FetchError) as literal:
        fetch_module._open("https://127.0.0.1:9/vlsp.zip", None, 5.0)
    assert literal.value.reason == "FETCH_BLOCKED", "port 9 refuses, so FETCH_FAILED would mean no check ran"
    request = urllib.request.Request("https://kho.example/vlsp.zip")
    redirect = fetch_module._HttpsOnlyRedirect()
    with pytest.raises(FetchError) as plain:
        redirect.redirect_request(request, None, 302, "Found", {}, "http://kho.example/vlsp.zip")
    assert plain.value.reason == "FETCH_BLOCKED"
    assert redirect.redirect_request(request, None, 302, "Found", {}, "https://cdn.example/vlsp.zip") is not None
