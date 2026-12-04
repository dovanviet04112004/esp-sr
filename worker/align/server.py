"""The align service of KEHOACH 10.8: POST /align takes a 16 kHz mono WAV and the text of each line said in it, and
answers every written word with its times, line by line, by the forced aligner make spans uses (KEHOACH 3.11); GET
/health answers once it is up."""

import base64
import contextlib
import json
import os
import subprocess
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from srpipe.lang.normalize import LangError, normalize

MS_PER_S = 1000
# The longest word contracts/schema/transcript.schema.json takes.
WORD_MAX = 64


def settings() -> dict:
    """Every setting from the environment, read once; a missing one stops the service before it serves."""
    names = [
        "ALIGN_ACOUSTIC",
        "ALIGN_DICTIONARY",
        "ALIGN_MODEL_NAME",
        "ALIGN_TIMEOUT_S",
        "ALIGN_MAX_BYTES",
        "ALIGN_PORT",
    ]
    missing = [name for name in names if not os.environ.get(name)]
    if missing:
        sys.exit(f"align: set {', '.join(missing)}")
    return {name: os.environ[name] for name in names}


def written(text: str) -> list[tuple[str, list[str]]]:
    """Each written word of text with the syllables the aligner's dictionary spells it as: "12" is "mười hai"."""
    out = []
    for word in text.split():
        said: list[str] = []
        # A word normalize refuses or empties, as a dash, is shown but not aligned.
        with contextlib.suppress(LangError):
            said = normalize(word).split()
        out.append((word, said))
    return out


def regrouped(lines: list[list[tuple[str, list[str]]]], syllables: list[dict]) -> list[dict]:
    """The aligned syllables back as written words, each from its first syllable's start to its last one's end."""
    out, at = [], 0
    for line in lines:
        words = []
        for word, said in line:
            if said:
                first, last = syllables[at], syllables[at + len(said) - 1]
                words.append({"startMs": first["startMs"], "endMs": last["endMs"], "word": word[:WORD_MAX]})
                at += len(said)
        out.append({"words": words})
    return out


def aligned(cfg: dict, wav: bytes, said: list[str]) -> list[dict]:
    """Each syllable of said with its times in ms, or [] when the aligner cannot place them."""
    with tempfile.TemporaryDirectory() as work:
        speaker = Path(work) / "corpus" / "s"
        speaker.mkdir(parents=True)
        (speaker / "u.wav").write_bytes(wav)
        (speaker / "u.lab").write_text(" ".join(said), encoding="utf-8")
        out = Path(work) / "aligned"
        cmd = ["mfa", "align", str(speaker.parent), cfg["ALIGN_ACOUSTIC"], cfg["ALIGN_DICTIONARY"], str(out)]
        cmd += ["--output_format", "json", "-j", "1", "--clean", "--quiet"]
        done = subprocess.run(cmd, capture_output=True, timeout=float(cfg["ALIGN_TIMEOUT_S"]), check=False)
        answer = out / "s" / "u.json"
        if done.returncode != 0 or not answer.exists():
            sys.stderr.write(f"align: mfa exit {done.returncode}: {done.stderr.decode(errors='replace')[-400:]}\n")
            return []
        entries = json.loads(answer.read_text(encoding="utf-8"))["tiers"]["words"]["entries"]
    return [
        {"startMs": round(start * MS_PER_S), "endMs": round(end * MS_PER_S)}
        for start, end, word in entries
        if word.strip()
    ]


def main() -> None:
    cfg = settings()
    # mfa align uses the one model folder; a second request waits for the first.
    lock = threading.Lock()
    body_max = int(cfg["ALIGN_MAX_BYTES"])

    class Handler(BaseHTTPRequestHandler):
        def answer(self, status: int, body: dict) -> None:
            raw = json.dumps(body, ensure_ascii=False).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self) -> None:
            if self.path == "/health":
                self.answer(200, {"model": cfg["ALIGN_MODEL_NAME"]})
            else:
                self.answer(404, {"message": "ROUTE_NOT_FOUND"})

        def do_POST(self) -> None:
            if self.path != "/align":
                self.answer(404, {"message": "ROUTE_NOT_FOUND"})
                return
            size = int(self.headers.get("Content-Length") or 0)
            if size <= 0 or size > body_max:
                self.answer(413 if size > 0 else 400, {"message": "BODY_TOO_LARGE" if size > 0 else "BODY_INVALID"})
                return
            try:
                asked = json.loads(self.rfile.read(size))
                wav = base64.b64decode(asked["wav"], validate=True)
                lines = [written(str(text)) for text in asked["texts"]]
            except (ValueError, KeyError, TypeError):
                self.answer(400, {"message": "BODY_INVALID"})
                return
            said = [syllable for line in lines for _, syllables in line for syllable in syllables]
            if not said:
                self.answer(400, {"message": "TEXT_EMPTY"})
                return
            with lock:
                timed = aligned(cfg, wav, said)
            # Syllables go back to their words by count, so one more or fewer would shift every word after it.
            if len(timed) != len(said):
                self.answer(422, {"message": "ALIGN_FAILED"})
                return
            self.answer(200, {"model": cfg["ALIGN_MODEL_NAME"], "lines": regrouped(lines, timed)})

        def log_message(self, format: str, *args: object) -> None:
            sys.stderr.write(f"align: {self.address_string()} {format % args}\n")

    ThreadingHTTPServer(("0.0.0.0", int(cfg["ALIGN_PORT"])), Handler).serve_forever()


if __name__ == "__main__":
    main()
