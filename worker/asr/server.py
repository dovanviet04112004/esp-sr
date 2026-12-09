"""The asr service of KEHOACH 10.8: POST /transcribe takes a 16 kHz mono WAV and answers its transcript, timed to the
millisecond as contracts/schema/transcript.schema.json lays it out; POST /check takes a sample and the phrase it should
say and answers the transcript, both texts as lang_vi reads them, and the CER between them; GET /health answers once the
model is loaded. The model is the Zipformer transducer of ml/configs/common/tts.yaml asr_service, on the CPU."""

import base64
import contextlib
import glob
import io
import json
import os
import sys
import threading
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from itertools import pairwise

import numpy as np
import sherpa_onnx
import soundfile as sf
from srpipe.lang.normalize import LangError, normalize

FS_HZ = 16000
MS_PER_S = 1000
FEATURE_DIM = 80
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
WORD_START = "▁"  # a word's first BPE piece; results show a space
# The model times a token's start only: a line's last word ends this much later.
LAST_WORD_S = 0.3
CUT_SEARCH_S = 3.0
QUIET_FRAME = FS_HZ // 10


@dataclass(frozen=True)
class Rules:
    """How heard words become lines, from asr_service of tts.yaml."""

    chunk_s: float
    pause_s: float
    line_words: int
    fillers: frozenset[str]


def settings() -> dict:
    """Every setting from the environment, read once; a missing one stops the service before it loads a model."""
    names = [
        "ASR_MODEL_DIR",
        "ASR_MODEL_NAME",
        "ASR_THREADS",
        "ASR_DECODING",
        "ASR_MAX_ACTIVE_PATHS",
        "ASR_CHUNK_S",
        "ASR_PAUSE_MS",
        "ASR_LINE_WORDS",
        "ASR_FILLERS",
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
    """Whether a line holds more words than anyone says in its span: no speech made it (KEHOACH 10.8)."""
    return words >= RATE_WORDS_MIN and words > WORDS_PER_S_MAX * max(end_s - start_s, 0.0)


def only_model_file(folder: str, pattern: str) -> str:
    found = glob.glob(os.path.join(folder, pattern))
    if len(found) != 1:
        sys.exit(f"asr: {folder} holds {len(found)} files like {pattern}, not one")
    return found[0]


def load(cfg: dict) -> sherpa_onnx.OfflineRecognizer:
    folder = cfg["ASR_MODEL_DIR"]
    return sherpa_onnx.OfflineRecognizer.from_transducer(
        encoder=only_model_file(folder, "encoder*.onnx"),
        decoder=only_model_file(folder, "decoder*.onnx"),
        joiner=only_model_file(folder, "joiner*.onnx"),
        tokens=os.path.join(folder, "tokens.txt"),
        num_threads=int(cfg["ASR_THREADS"]),
        sample_rate=FS_HZ,
        feature_dim=FEATURE_DIM,
        decoding_method=cfg["ASR_DECODING"],
        max_active_paths=int(cfg["ASR_MAX_ACTIVE_PATHS"]),
    )


def cuts(audio: np.ndarray, chunk_s: float) -> list[int]:
    """Sample indices that split audio into chunks of at most chunk_s, each at the quietest 100 ms near its mark."""
    bounds, start, chunk = [0], 0, round(chunk_s * FS_HZ)
    while len(audio) - start > chunk:
        mark = start + chunk
        low = max(start + QUIET_FRAME, mark - round(CUT_SEARCH_S * FS_HZ))
        frames = range(low, mark - QUIET_FRAME + 1, QUIET_FRAME)
        quietest = min(frames, key=lambda at: float(np.mean(audio[at : at + QUIET_FRAME] ** 2)), default=mark)
        start = quietest + QUIET_FRAME // 2
        bounds.append(start)
    return [*bounds, len(audio)]


def heard_words(
    recognizer: sherpa_onnx.OfflineRecognizer, audio: np.ndarray, chunk_s: float
) -> list[tuple[str, float]]:
    """Every word the model hears with the start of its first token, in seconds from the recording's start."""
    words: list[tuple[str, float]] = []
    bounds = cuts(audio, chunk_s)
    for begin, end in pairwise(bounds):
        stream = recognizer.create_stream()
        stream.accept_waveform(FS_HZ, audio[begin:end])
        recognizer.decode_stream(stream)
        offset = begin / FS_HZ
        fresh = True
        tokens = list(stream.result.tokens)
        # A model without token times still gives its words, all at the chunk's start.
        times = [*stream.result.timestamps, *[0.0] * len(tokens)][: len(tokens)]
        for token, at in zip(tokens, times, strict=True):
            # <blk>, <unk> and their pieces are no speech.
            if "<" in token or ">" in token:
                fresh = True
                continue
            piece = token.replace(WORD_START, " ")
            starts_word = piece.startswith(" ")
            piece = piece.strip()
            if not piece:
                fresh = True
                continue
            if starts_word or fresh or not words:
                words.append((piece, offset + float(at)))
            else:
                words[-1] = (words[-1][0] + piece, words[-1][1])
            fresh = False
    return [(word.lower(), at) for word, at in words]


def lines(words: list[tuple[str, float]], rules: Rules) -> list[list[tuple[str, float]]]:
    out: list[list[tuple[str, float]]] = []
    for word in words:
        if not out or word[1] - out[-1][-1][1] >= rules.pause_s or len(out[-1]) >= rules.line_words:
            out.append([])
        out[-1].append(word)
    return out


def transcript(recognizer, name: str, rules: Rules, wav: bytes, max_s: float) -> dict:
    """The transcript of one WAV; raises ValueError on a file that is not 16 kHz mono or runs past max_s."""
    audio, fs_hz = sf.read(io.BytesIO(wav), dtype="float32", always_2d=True)
    if fs_hz != FS_HZ or audio.shape[1] != 1:
        raise ValueError("WAV_NOT_16K_MONO")
    if audio.shape[0] > max_s * FS_HZ:
        raise ValueError("WAV_TOO_LONG")
    length_s = audio.shape[0] / FS_HZ
    segments, words = [], []
    dropped = 0
    for line in lines(heard_words(recognizer, audio[:, 0], rules.chunk_s), rules):
        said = [word for word, _ in line]
        starts = [at for _, at in line]
        ends = [*starts[1:], min(starts[-1] + LAST_WORD_S, length_s)]
        if all(word in rules.fillers for word in said) or made_up(len(said), starts[0], ends[-1]):
            dropped += 1
            continue
        text = printable(" ".join(said))[:SEGMENT_TEXT_MAX]
        if not text or len(segments) == SEGMENTS_MAX:
            continue
        at = len(segments)
        segments.append({"startMs": ms(starts[0]), "endMs": ms(ends[-1]), "text": text})
        for word, start, end in zip(said, starts, ends, strict=True):
            spoken = printable(word)[:WORD_MAX]
            if spoken and len(words) < WORDS_MAX:
                words.append({"startMs": ms(start), "endMs": ms(end), "word": spoken, "segment": at})
    if dropped:
        print(f"asr: {dropped} line(s) of fillers alone or faster than speech dropped", file=sys.stderr, flush=True)
    text = " ".join(one["text"] for one in segments)[:TEXT_MAX]
    return {"text": text, "source": "ASR", "model": name, "segments": segments, "words": words}


def main() -> None:
    cfg = settings()
    rules = Rules(
        chunk_s=float(cfg["ASR_CHUNK_S"]),
        pause_s=float(cfg["ASR_PAUSE_MS"]) / MS_PER_S,
        line_words=int(cfg["ASR_LINE_WORDS"]),
        fillers=frozenset(word.strip() for word in cfg["ASR_FILLERS"].split(",") if word.strip()),
    )
    recognizer = load(cfg)
    # The model runs one file at a time; a second request waits for the first.
    lock = threading.Lock()
    max_s = float(cfg["ASR_MAX_SECONDS"])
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
                    heard = transcript(recognizer, cfg["ASR_MODEL_NAME"], rules, body, max_s)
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
