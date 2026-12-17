"""The asr service of KEHOACH 10.8: POST /transcribe takes a 16 kHz mono WAV and answers its subtitles, marked,
capitalised and timed to the millisecond as contracts/schema/transcript.schema.json lays them out; POST /check takes a
sample and the phrase it should say and answers the transcript, both texts as lang_vi reads them, the CER between them
and the accents that say them alike; GET /health answers once both models are loaded. The Zipformer transducer of
ml/configs/common/tts.yaml asr_service hears the words, the net of KEHOACH 3.21 marks them and says where people would
cut, and srpipe.subtitle cuts the cues; all on the CPU."""

import base64
import contextlib
import io
import json
import os
import sys
import threading
from collections.abc import Callable
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import numpy as np
import soundfile as sf
from srpipe.generated.lang_vi import DIALECTS
from srpipe.lang.g2p import g2p
from srpipe.lang.normalize import LangError, normalize
from srpipe.subtitle import hear
from srpipe.subtitle.cues import Splitter
from srpipe.subtitle.punct import Punctuator
from srpipe.subtitle.transcript import Restore, subtitled

# The bounds of contracts/schema/transcript.schema.json.
TEXT_MAX = 8000
SEGMENTS_MAX = 256
WORDS_MAX = 2048
SEGMENT_TEXT_MAX = 1024
WORD_MAX = 64


@dataclass(frozen=True)
class Models:
    """What turns a recording into its transcript, and the settings it goes by."""

    hears: Callable[[np.ndarray], list[tuple[str, float]]]  # each word with the start of its first token in seconds
    restore: Restore
    splitter: Splitter
    name: str  # what a transcript's model field carries
    fillers: frozenset[str]
    max_s: float


def settings() -> dict:
    """Every setting from the environment, read once; a missing one stops the service before it loads a model."""
    names = [
        "ASR_MODEL_DIR",
        "ASR_MODEL_NAME",
        "ASR_THREADS",
        "ASR_DECODING",
        "ASR_MAX_ACTIVE_PATHS",
        "ASR_CHUNK_S",
        "ASR_PUNCT_DIR",
        "ASR_FILLERS",
        "ASR_MAX_SECONDS",
        "ASR_PORT",
    ]
    missing = [name for name in names if not os.environ.get(name)]
    if missing:
        sys.exit(f"asr: set {', '.join(missing)}")
    return {name: os.environ[name] for name in names}


def load(cfg: dict) -> Models:
    """Both nets from the folders the image carries."""
    threads, chunk_s = int(cfg["ASR_THREADS"]), float(cfg["ASR_CHUNK_S"])
    punctuator = Punctuator(Path(cfg["ASR_PUNCT_DIR"]), threads)
    recogniser = hear.recogniser(
        Path(cfg["ASR_MODEL_DIR"]), threads, cfg["ASR_DECODING"], int(cfg["ASR_MAX_ACTIVE_PATHS"])
    )
    return Models(
        hears=lambda audio: hear.words(recogniser, audio, chunk_s),
        restore=punctuator.restore,
        splitter=Splitter(punctuator.habits, punctuator.compounds),
        name=f"{cfg['ASR_MODEL_NAME']}+punct-{punctuator.name}",
        fillers=frozenset(word.strip() for word in cfg["ASR_FILLERS"].split(",") if word.strip()),
        max_s=float(cfg["ASR_MAX_SECONDS"]),
    )


def printable(text: str) -> str:
    return "".join(ch for ch in text if ch >= " ").strip()


def normalized(text: str) -> str:
    """The text as lang_vi reads it: NFC, lower case, numbers spoken, no punctuation; a word it refuses is left out."""
    out: list[str] = []
    for word in text.split():
        with contextlib.suppress(LangError):
            out += normalize(word).split()
    return " ".join(out)


def cer(heard: str, said: str) -> float:
    """Character edit distance from said to heard over the length of said, spaces counted."""
    if not said:
        return 1.0 if heard else 0.0
    previous = list(range(len(said) + 1))
    for row, got in enumerate(heard, 1):
        current = [row]
        for column, want in enumerate(said, 1):
            current.append(min(previous[column] + 1, current[column - 1] + 1, previous[column - 1] + (got != want)))
        previous = current
    return previous[-1] / len(said)


def spoken(text: str, dialect: int) -> list[list[int] | str]:
    """Each word of a normalised text as an accent says it; one lang_vi cannot read stands as it is written."""
    out: list[list[int] | str] = []
    for word in text.split():
        try:
            out.append(g2p(word, dialect))
        except LangError:
            out.append(word)
    return out


def alike(heard: str, said: str) -> list[str]:
    """The accents that say both normalised texts the same: "chai" and "trai" are one word in the north."""
    return [name for at, name in enumerate(DIALECTS) if spoken(heard, at) == spoken(said, at)]


def transcript(models: Models, wav: bytes) -> dict:
    """The transcript of one WAV; raises ValueError on a file that is not 16 kHz mono or runs past max_s. A segment is a
    subtitle cue, with its line break and no-break spaces; the whole text has plain spaces, which search reads."""
    audio, fs_hz = sf.read(io.BytesIO(wav), dtype="float32", always_2d=True)
    if fs_hz != hear.FS_HZ or audio.shape[1] != 1:
        raise ValueError("WAV_NOT_16K_MONO")
    if audio.shape[0] > models.max_s * hear.FS_HZ:
        raise ValueError("WAV_TOO_LONG")
    mono = audio[:, 0]
    heard = [(printable(word)[:WORD_MAX], at) for word, at in models.hears(mono)]
    shown, cues, dropped = subtitled(
        [(word, at) for word, at in heard if word], mono, hear.FS_HZ, models.restore, models.splitter, models.fillers
    )
    segments, words = [], []
    for at, cue in enumerate(cues[:SEGMENTS_MAX]):
        taken = shown[cue.first : cue.last + 1]
        segments.append({"startMs": taken[0].start_ms, "endMs": taken[-1].end_ms, "text": cue.text[:SEGMENT_TEXT_MAX]})
        for word in taken:
            if len(words) < WORDS_MAX:
                words.append(
                    {"startMs": word.start_ms, "endMs": word.end_ms, "word": word.text[:WORD_MAX], "segment": at}
                )
    if dropped:
        print(f"asr: {dropped} word(s) no one said dropped", file=sys.stderr, flush=True)
    text = " ".join(word.text for word in shown)[:TEXT_MAX]
    return {"text": text, "source": "ASR", "model": models.name, "segments": segments, "words": words}


def main() -> None:
    cfg = settings()
    models = load(cfg)
    # The models run one file at a time; a second request waits for the first.
    lock = threading.Lock()
    body_max = int(models.max_s * hear.FS_HZ * 2) + 4096
    # /check carries the WAV in base64, a third longer, with its phrase beside it.
    check_max = body_max * 4 // 3 + 4096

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
                self.answer(200, {"model": models.name})
            else:
                self.answer(404, {"message": "ROUTE_NOT_FOUND"})

        def do_POST(self) -> None:
            if self.path not in ("/transcribe", "/check"):
                self.answer(404, {"message": "ROUTE_NOT_FOUND"})
                return
            size = int(self.headers.get("Content-Length") or 0)
            if size <= 0 or size > (body_max if self.path == "/transcribe" else check_max):
                self.answer(413 if size > 0 else 400, {"message": "BODY_TOO_LARGE" if size > 0 else "BODY_INVALID"})
                return
            body = self.rfile.read(size)
            expected = None
            if self.path == "/check":
                try:
                    asked = json.loads(body)
                    body, expected = base64.b64decode(asked["wav"], validate=True), str(asked["expected"])
                except (ValueError, KeyError, TypeError):
                    self.answer(400, {"message": "BODY_INVALID"})
                    return
            try:
                with lock:
                    heard = transcript(models, body)
            except ValueError as error:
                self.answer(400, {"message": str(error)})
                return
            except sf.LibsndfileError:
                self.answer(400, {"message": "WAV_INVALID"})
                return
            if expected is None:
                self.answer(200, heard)
                return
            text, said = normalized(heard["text"]), normalized(expected)
            judged = {"heard": text, "said": said, "cer": round(cer(text, said), 4), "alike": alike(text, said)}
            self.answer(200, {"transcript": heard, **judged})

        def log_message(self, format: str, *args: object) -> None:
            sys.stderr.write(f"asr: {self.address_string()} {format % args}\n")

    ThreadingHTTPServer(("0.0.0.0", int(cfg["ASR_PORT"])), Handler).serve_forever()


if __name__ == "__main__":
    main()
