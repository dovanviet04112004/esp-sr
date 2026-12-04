"""Releases a machine sends: the RELEASE lines a step prints, the api call with its token, and the token made once."""

from __future__ import annotations

import hashlib
import json
import threading
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import ClassVar
from urllib.parse import parse_qs, urlparse

import pytest
from srworker import config, release

TOKEN = "ab" * 32
COMMIT = "a2c0b86c9f1e4d3b2a1908f7e6d5c4b3a2918070"


class FakeApi(BaseHTTPRequestHandler):
    """POST /api/releases as the api answers it: the machine's token or PUBLISH_TOKEN_REJECTED, a file kept once."""

    seen: ClassVar[list[dict]] = []
    kept: ClassVar[dict[str, str]] = {}
    refuse: ClassVar[str | None] = None

    def do_POST(self) -> None:
        body = self.rfile.read(int(self.headers["Content-Length"]))
        url = urlparse(self.path)
        query = {key: values[0] for key, values in parse_qs(url.query).items()}
        FakeApi.seen.append({"path": url.path, "query": query, "body": body, "auth": self.headers["Authorization"]})
        if self.headers["Authorization"] != f"Bearer {TOKEN}" or FakeApi.refuse:
            status, answer = (401, "PUBLISH_TOKEN_REJECTED") if FakeApi.refuse is None else (409, FakeApi.refuse)
            self._answer(status, {"statusCode": status, "message": answer})
            return
        digest = hashlib.sha256(body).hexdigest()
        existing = digest in FakeApi.kept
        release_id = FakeApi.kept.setdefault(digest, f"id-{len(FakeApi.kept)}")
        kept = {"id": release_id, "version": "img-1", **{key: query[key] for key in ("kind", "chip", "board")}}
        self._answer(200 if existing else 201, {"release": kept, "existing": existing})

    def _answer(self, status: int, body: dict) -> None:
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *_: object) -> None:
        return


@pytest.fixture()
def api() -> Iterator[config.Api]:
    FakeApi.seen, FakeApi.kept, FakeApi.refuse = [], {}, None
    server = ThreadingHTTPServer(("127.0.0.1", 0), FakeApi)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield config.Api(f"http://127.0.0.1:{server.server_address[1]}/api", TOKEN)
    server.shutdown()


def packed(repo: Path, board: str) -> str:
    image = repo / "ml" / "artifacts" / "release" / f"models_{board}.bin"
    image.parent.mkdir(parents=True, exist_ok=True)
    image.write_bytes(b"SRMD" + board.encode() * 64)
    return f"RELEASE kind=MODELS chip=esp32s3 board={board} min_fw=0.1.0 file=ml/artifacts/release/models_{board}.bin\n"


def test_the_lines_a_step_prints_name_its_images_and_nothing_else_counts(tmp_path: Path) -> None:
    lines = ["cd ml && uv run python -m srpipe.export.pack_models ...\n", packed(tmp_path, "B"), packed(tmp_path, "C")]
    images = release.declared(lines, tmp_path)
    assert [(one.kind, one.board, one.min_fw, one.file.name) for one in images] == [
        ("MODELS", "B", "0.1.0", "models_B.bin"),
        ("MODELS", "C", "0.1.0", "models_C.bin"),
    ]
    loose = ["RELEASE kind=MODELS chip=esp32s3 file=x.bin", "RELEASE kind=OTHER chip=esp32s3 board=C file=x.bin"]
    assert release.declared(loose, tmp_path) == [], "negative control: a line short of its fields names nothing"
    with pytest.raises(release.RefusedError, match="outside the repo"):
        release.declared(["RELEASE kind=MODELS chip=esp32s3 board=C file=../../etc/passwd"], tmp_path)


def test_a_release_step_sends_each_image_with_its_chain_and_commit_and_a_kept_file_is_no_failure(
    tmp_path: Path, api: config.Api
) -> None:
    lines = [packed(tmp_path, "B"), packed(tmp_path, "C")]
    log: list[str] = []
    assert release.send_declared(api, lines, tmp_path, COMMIT, "chain-1", log.append) is None
    assert [(one["path"], one["query"]["board"], one["auth"]) for one in FakeApi.seen] == [
        ("/api/releases", "B", f"Bearer {TOKEN}"),
        ("/api/releases", "C", f"Bearer {TOKEN}"),
    ]
    assert FakeApi.seen[0]["query"] == {
        "kind": "MODELS",
        "chip": "esp32s3",
        "board": "B",
        "commit": COMMIT,
        "minFwVersion": "0.1.0",
        "chainId": "chain-1",
    }
    assert FakeApi.seen[1]["body"] == (tmp_path / "ml/artifacts/release/models_C.bin").read_bytes()
    assert release.send_declared(api, lines, tmp_path, COMMIT, "chain-2", log.append) is None
    assert sum("already kept as" in line for line in log) == 2, "the same files again link, never fail"
    assert all(TOKEN not in line for line in log), "the token never reaches the job's log"


def test_a_release_step_fails_when_it_names_nothing_or_the_api_refuses(tmp_path: Path, api: config.Api) -> None:
    log: list[str] = []
    nothing = ["make: nothing to be done\n"]
    assert release.send_declared(api, nothing, tmp_path, COMMIT, None, log.append) == "RELEASE_FAILED"
    assert FakeApi.seen == []
    FakeApi.refuse = "RELEASE_VERSION_TAKEN"
    assert release.send_declared(api, [packed(tmp_path, "C")], tmp_path, COMMIT, None, log.append) == "RELEASE_FAILED"
    assert "RELEASE_VERSION_TAKEN" in log[-1]
    stranger = config.Api(api.url, "cd" * 32)
    FakeApi.refuse = None
    with pytest.raises(release.RefusedError) as refused:
        release.publish(stranger, release.declared([packed(tmp_path, "C")], tmp_path)[0], COMMIT)
    assert refused.value.code == "PUBLISH_TOKEN_REJECTED"
    nowhere = config.Api("http://127.0.0.1:9/api", TOKEN)
    with pytest.raises(release.RefusedError, match="API_UNREACHABLE"):
        release.publish(nowhere, release.declared([packed(tmp_path, "C")], tmp_path)[0], COMMIT)


def test_make_release_sends_one_file_and_says_what_the_api_kept(
    tmp_path: Path, api: config.Api, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    image = tmp_path / "esp_sr.bin"
    image.write_bytes(b"\xe9firmware")
    monkeypatch.setenv("WORKER_API_URL", api.url)
    monkeypatch.setenv("WORKER_API_TOKEN", TOKEN)
    argv = ["send", "FIRMWARE", "esp32s3", "C", str(image), "--commit", COMMIT, "--version", "0.2.0", "--note", "Wi-Fi"]
    assert release.main(argv) == 0
    assert FakeApi.seen[0]["query"] == {
        "kind": "FIRMWARE",
        "chip": "esp32s3",
        "board": "C",
        "commit": COMMIT,
        "version": "0.2.0",
        "note": "Wi-Fi",
    }
    assert "kept as id-0" in capsys.readouterr().out
    monkeypatch.setenv("WORKER_API_TOKEN", "short")
    assert release.main(argv) == 2, "a token of another shape stops before anything is sent"
    assert len(FakeApi.seen) == 1


def test_a_machine_gets_its_token_once_and_only_the_sha256_leaves_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    env_file = tmp_path / ".env"
    env_file.write_text("WORKER_NAME=gpu-box\n")
    monkeypatch.delenv("WORKER_API_TOKEN", raising=False)
    monkeypatch.setenv("WORKER_NAME", "gpu-box")
    assert release.main(["token", str(env_file)]) == 0
    written = env_file.read_text().splitlines()[-1].removeprefix("WORKER_API_TOKEN=")
    assert config.TOKEN.match(written)
    said = capsys.readouterr().out
    assert said.strip().endswith(f"gpu-box:{hashlib.sha256(written.encode()).hexdigest()}")
    assert written not in said, "the token itself is never printed"
    assert release.main(["token", str(env_file)]) == 2, "a token in the file the environment lacks is not made twice"
    monkeypatch.setenv("WORKER_API_TOKEN", written)
    assert release.main(["token", str(env_file)]) == 0
    assert env_file.read_text().count("WORKER_API_TOKEN=") == 1
    assert capsys.readouterr().out == said


def test_a_token_fills_the_placeholder_of_the_example_or_starts_a_line_of_its_own(tmp_path: Path) -> None:
    copied = tmp_path / "copied.env"
    copied.write_text("WORKER_API_URL=http://127.0.0.1:8080/api\nWORKER_API_TOKEN=\nWORKER_NAME=dev-pc\n")
    release.token_line(copied, None, "dev-pc")
    lines = copied.read_text().splitlines()
    assert [line.split("=")[0] for line in lines] == ["WORKER_API_URL", "WORKER_API_TOKEN", "WORKER_NAME"]
    assert config.TOKEN.match(lines[1].removeprefix("WORKER_API_TOKEN="))
    unended = tmp_path / "unended.env"
    unended.write_text("WORKER_GPU=true")
    release.token_line(unended, None, "dev-pc")
    assert unended.read_text().splitlines()[0] == "WORKER_GPU=true", "the last line keeps its value"


def test_the_api_settings_are_checked_before_any_job() -> None:
    good = {"WORKER_API_URL": "http://127.0.0.1:8080/api/", "WORKER_API_TOKEN": TOKEN}
    assert config.load_api(good) == config.Api("http://127.0.0.1:8080/api", TOKEN)
    assert TOKEN not in repr(config.load_api(good))
    for loose in ({}, {**good, "WORKER_API_URL": "127.0.0.1:8080"}, {**good, "WORKER_API_TOKEN": "AB" * 32}):
        with pytest.raises(config.ConfigError):
            config.load_api(loose)
