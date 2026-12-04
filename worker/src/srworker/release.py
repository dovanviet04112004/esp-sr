"""Releases sent to the api with this machine's token, and the token itself, made once per machine (KEHOACH 10.10).
The images come from a chain's release step, which names them in RELEASE lines (KEHOACH 10.9), or from make release
and make models-release.

Run: python -m srworker.release send <KIND> <chip> <board> <file> --commit <sha> [--version V] [--min-fw V] [--note N]
     python -m srworker.release token <env file>"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import secrets
import sys
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from pathlib import Path

from srworker import config

PREFIX = "RELEASE "
# The one way a step names what it releases: make models-pack prints a line per image (KEHOACH 10.9).
LINE = re.compile(
    r"^RELEASE kind=(FIRMWARE|MODELS|VISION) chip=([a-z0-9]+) board=([A-Za-z0-9_-]{1,16})"
    r"(?: min_fw=(\d+\.\d+\.\d+))? file=(\S+)$"
)
FAILED = "RELEASE_FAILED"
TIMEOUT_S = 120.0
TOKEN_BYTES = 32
HINTS = {
    "RELEASE_VERSION_TAKEN": "another file holds this version for this board: raise PROJECT_VER in a commit",
    "PUBLISH_TOKEN_REJECTED": "the api knows no machine by this token: make release-token prints its line for the api",
    "PUBLISHING_OFF": "the api has no RELEASE_PUBLISHERS: add the line make release-token prints, restart the api",
}


class RefusedError(RuntimeError):
    """The api did not take an image: the code it answered, or why it could not be asked."""

    def __init__(self, code: str, status: int | None = None) -> None:
        super().__init__(code if status is None else f"{status} {code}")
        self.code = code


@dataclass(frozen=True)
class Image:
    kind: str
    chip: str
    board: str
    file: Path
    min_fw: str | None = None


def declared(lines: Iterable[str], repo: Path) -> list[Image]:
    """The images a step's RELEASE lines name, each a file inside repo; other lines are the step's own log."""
    root = repo.resolve()
    images: list[Image] = []
    for line in lines:
        found = LINE.match(line.strip())
        if not found:
            continue
        kind, chip, board, min_fw, name = found.groups()
        file = (root / name).resolve()
        if not file.is_relative_to(root):
            raise RefusedError(f"RELEASE line names {name}, outside the repo")
        images.append(Image(kind, chip, board, file, min_fw))
    return images


def _code_of(error: urllib.error.HTTPError) -> str:
    try:
        return str(json.loads(error.read()).get("message") or f"HTTP_{error.code}")
    except (ValueError, AttributeError):
        return f"HTTP_{error.code}"


def publish(
    api: config.Api,
    image: Image,
    commit: str,
    *,
    chain_id: str | None = None,
    version: str | None = None,
    note: str | None = None,
) -> dict:
    """Send one image to POST /releases; the api's answer: the release, and whether it held the file already."""
    query = {"kind": image.kind, "chip": image.chip, "board": image.board, "commit": commit}
    extra = {"minFwVersion": image.min_fw, "version": version, "note": note, "chainId": chain_id}
    query |= {key: value for key, value in extra.items() if value}
    try:
        body = image.file.read_bytes()
    except OSError as error:
        raise RefusedError(f"cannot read {image.file}: {error.strerror}") from None
    request = urllib.request.Request(
        f"{api.url}/releases?{urllib.parse.urlencode(query)}",
        data=body,
        method="POST",
        headers={"Authorization": f"Bearer {api.token}", "Content-Type": "application/octet-stream"},
    )
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_S) as answer:
            return json.load(answer)
    except urllib.error.HTTPError as error:
        raise RefusedError(_code_of(error), error.code) from None
    except OSError as error:
        raise RefusedError(f"API_UNREACHABLE at {api.url}: {getattr(error, 'reason', error)}") from None


def said(answer: dict) -> str:
    kept = answer["release"]
    how = "already kept as" if answer["existing"] else "kept as"
    return f"{kept['kind']} {kept['version']} for {kept['chip']} board {kept['board']}: {how} {kept['id']}"


def send_declared(
    api: config.Api, lines: list[str], repo: Path, commit: str, chain_id: str | None, write: Callable[[str], None]
) -> str | None:
    """Send every image a release step named, in order; the reason the step failed, or None once all are kept."""
    try:
        images = declared(lines, repo)
    except RefusedError as error:
        write(f"release refused: {error}\n")
        return FAILED
    if not images:
        write("the release step named no image: it printed no RELEASE line\n")
        return FAILED
    for image in images:
        try:
            answer = publish(api, image, commit, chain_id=chain_id)
        except RefusedError as error:
            write(f"release {image.kind} for board {image.board} refused: {error}\n")
            return FAILED
        write(f"release {said(answer)}\n")
    return None


def token_line(env_file: Path, held: str | None, name: str) -> str:
    """The RELEASE_PUBLISHERS entry of the machine called name: the token it holds, or a new one written into env_file
    once; only its sha256 leaves the machine."""
    token = held
    if token is None:
        text = env_file.read_text(encoding="utf-8")
        if re.search(r"^WORKER_API_TOKEN=\S", text, re.M):
            raise config.ConfigError(f"{env_file} has a WORKER_API_TOKEN line the environment did not get")
        token = secrets.token_hex(TOKEN_BYTES)
        line = f"WORKER_API_TOKEN={token}"
        if re.search(r"^WORKER_API_TOKEN=$", text, re.M):
            text = re.sub(r"^WORKER_API_TOKEN=$", line, text, count=1, flags=re.M)
        else:
            text = f"{text}{'' if text.endswith(chr(10)) or not text else chr(10)}{line}\n"
        env_file.write_text(text, encoding="utf-8")
    return f"{name}:{hashlib.sha256(token.encode()).hexdigest()}"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    steps = parser.add_subparsers(dest="step", required=True)
    send = steps.add_parser("send", help="send one image as a release")
    send.add_argument("kind", choices=["FIRMWARE", "MODELS", "VISION"])
    send.add_argument("chip")
    send.add_argument("board")
    send.add_argument("file", type=Path)
    send.add_argument("--commit", required=True)
    send.add_argument("--version")
    send.add_argument("--min-fw")
    send.add_argument("--note")
    token = steps.add_parser("token", help="make this machine's release token once, and print its line for the api")
    token.add_argument("env_file", type=Path)
    args = parser.parse_args(argv)
    try:
        if args.step == "token":
            line = token_line(args.env_file, config.own_token(), config.machine_name())
            print(f"add to RELEASE_PUBLISHERS of the api (deploy/.env), comma-separated: {line}")
            return 0
        image = Image(args.kind, args.chip, args.board, args.file, args.min_fw)
        answer = publish(config.load_api(), image, args.commit, version=args.version, note=args.note)
    except config.ConfigError as error:
        print(error, file=sys.stderr)
        return 2
    except RefusedError as error:
        print(f"the api refused it: {error}", file=sys.stderr)
        if error.code in HINTS:
            print(HINTS[error.code], file=sys.stderr)
        return 1
    print(said(answer))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
