"""The asr service of KEHOACH 10.8: POST /transcribe takes a 16 kHz mono WAV and answers its transcript, timed to the
millisecond as contracts/schema/transcript.schema.json lays it out; POST /check takes a sample and the phrase it should
say and answers the transcript, both texts as lang_vi reads them, and the CER between them; GET /health answers once the
model is loaded."""

import base64
import contextlib
import io
import json
import os
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import soundfile as sf
from faster_whisper import WhisperModel
from srpipe.lang.normalize import LangError, normalize

FS_HZ = 16000
MS_PER_S = 1000
# The bounds of contracts/schema/transcript.schema.json.
TEXT_MAX = 8000
SEGMENTS_MAX = 256
WORDS_MAX = 2048
SEGMENT_TEXT_MAX = 1024
WORD_MAX = 64
# Speech reads at most ~5 words a second here, Whisper's made-up sentences from 10.6 (measurements/tts_engines.md §8).
WORDS_PER_S_MAX = 8.0
# A lone word may sit on a short span and still be real; a made-up sentence is long.
RATE_WORDS_MIN = 3


def settings() -> dict:
    """Every setting from the environment, read once; a missing one stops the service before it loads a model."""
    names = [
        "ASR_MODEL_DIR",
        "ASR_MODEL_NAME",
        "ASR_DEVICE",
        "ASR_COMPUTE_TYPE",
        "ASR_BEAM_SIZE",
        "ASR_MAX_SECONDS",
        "ASR_PORT",
    ]
    missing = [name for name in names if not os.environ.get(name)]
    if missing:
        sys.exit(f"asr: set {', '.join(missing)}")
    return {name: os.environ[name] for name in names}


def ms(seconds: float) -> int:
    return max(0, round(seconds * MS_PER_S))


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


def made_up(words: int, start_s: float, end_s: float) -> bool:
    """Whether a segment holds more words than anyone says in its span: Whisper invented it (KEHOACH 10.8)."""
    return words >= RATE_WORDS_MIN and words > WORDS_PER_S_MAX * max(end_s - start_s, 0.0)


def transcript(model: WhisperModel, name: str, beam: int, wav: bytes, max_s: float) -> dict:
    """The transcript of one WAV; raises ValueError on a file that is not 16 kHz mono or runs past max_s."""
    audio, fs_hz = sf.read(io.BytesIO(wav), dtype="float32", always_2d=True)
    if fs_hz != FS_HZ or audio.shape[1] != 1:
        raise ValueError("WAV_NOT_16K_MONO")
    if audio.shape[0] > max_s * FS_HZ:
        raise ValueError("WAV_TOO_LONG")
    # Each recording stands alone: no text carried in from another one.
    found, _ = model.transcribe(
        audio[:, 0],
        language="vi",
        beam_size=beam,
        vad_filter=True,
        word_timestamps=True,
        condition_on_previous_text=False,
    )
    segments, words = [], []
    dropped = 0
    for segment in found:
        text = printable(segment.text)[:SEGMENT_TEXT_MAX]
        if not text or len(segments) == SEGMENTS_MAX:
            continue
        if made_up(len(segment.words or []), segment.start, segment.end):
            dropped += 1
            continue
        at = len(segments)
        segments.append({"startMs": ms(segment.start), "endMs": ms(segment.end), "text": text})
        for word in segment.words or []:
            spoken = printable(word.word)[:WORD_MAX]
            if spoken and len(words) < WORDS_MAX:
                words.append({"startMs": ms(word.start), "endMs": ms(word.end), "word": spoken, "segment": at})
    if dropped:
        said = f"asr: {dropped} segment(s) faster than {WORDS_PER_S_MAX:g} words a second dropped"
        print(said, file=sys.stderr, flush=True)
    text = " ".join(one["text"] for one in segments)[:TEXT_MAX]
    return {"text": text, "source": "ASR", "model": name, "segments": segments, "words": words}


def main() -> None:
    cfg = settings()
    model = WhisperModel(cfg["ASR_MODEL_DIR"], device=cfg["ASR_DEVICE"], compute_type=cfg["ASR_COMPUTE_TYPE"])
    # The model runs one file at a time; a second request waits for the first.
    lock = threading.Lock()
    beam, max_s = int(cfg["ASR_BEAM_SIZE"]), float(cfg["ASR_MAX_SECONDS"])
    body_max = int(max_s * FS_HZ * 2) + 4096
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
                self.answer(200, {"model": cfg["ASR_MODEL_NAME"]})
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
                    heard = transcript(model, cfg["ASR_MODEL_NAME"], beam, body, max_s)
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
            self.answer(200, {"transcript": heard, "heard": text, "said": said, "cer": round(cer(text, said), 4)})

        def log_message(self, format: str, *args: object) -> None:
            sys.stderr.write(f"asr: {self.address_string()} {format % args}\n")

    ThreadingHTTPServer(("0.0.0.0", int(cfg["ASR_PORT"])), Handler).serve_forever()


if __name__ == "__main__":
    main()
