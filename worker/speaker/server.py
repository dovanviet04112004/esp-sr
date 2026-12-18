"""The speaker service of KEHOACH 10.18: POST /embed takes a 16 kHz mono WAV and answers the unit-length speaker
embedding of the extractor make speaker-onnx wrote, with the model name every voiceprint and note score is kept under;
GET /health answers once the model is loaded. ONNX Runtime on the CPU, one recording at a time."""

import hashlib
import io
import json
import os
import sys
import threading
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import numpy as np
import onnxruntime as ort
import soundfile as sf

FS_HZ = 16000
# The names export.py gives the ONNX graph's input and output.
AUDIO, EMBEDDING = "audio", "embedding"


@dataclass(frozen=True)
class Extractor:
    """The loaded extractor and the bounds a recording must keep."""

    session: ort.InferenceSession
    name: str
    dims: int
    min_s: float
    max_s: float


def settings() -> dict:
    """Every setting from the environment, read once; a missing one stops the service before it loads the model."""
    names = [
        "SPEAKER_MODEL_DIR",
        "SPEAKER_MODEL_NAME",
        "SPEAKER_THREADS",
        "SPEAKER_MIN_SECONDS",
        "SPEAKER_MAX_SECONDS",
        "SPEAKER_PORT",
    ]
    missing = [name for name in names if not os.environ.get(name)]
    if missing:
        sys.exit(f"speaker: set {', '.join(missing)}")
    return {name: os.environ[name] for name in names}


def load(cfg: dict) -> Extractor:
    """The ONNX of the image, refused when it is not the file export.py checked against torch."""
    folder = Path(cfg["SPEAKER_MODEL_DIR"])
    meta = json.loads((folder / "meta.json").read_text(encoding="utf-8"))
    model = folder / "model.onnx"
    if hashlib.sha256(model.read_bytes()).hexdigest() != meta["onnx_sha256"]:
        sys.exit(f"speaker: {model} is not the file its meta.json was written for")
    options = ort.SessionOptions()
    options.intra_op_num_threads = int(cfg["SPEAKER_THREADS"])
    options.inter_op_num_threads = 1
    session = ort.InferenceSession(str(model), options, providers=["CPUExecutionProvider"])
    return Extractor(
        session=session,
        name=cfg["SPEAKER_MODEL_NAME"],
        dims=int(meta["dims"]),
        min_s=float(cfg["SPEAKER_MIN_SECONDS"]),
        max_s=float(cfg["SPEAKER_MAX_SECONDS"]),
    )


def embed(extractor: Extractor, wav: bytes) -> dict:
    """The unit embedding of one WAV; ValueError on a file not 16 kHz mono, too short or too long."""
    audio, fs_hz = sf.read(io.BytesIO(wav), dtype="float32", always_2d=True)
    if fs_hz != FS_HZ or audio.shape[1] != 1:
        raise ValueError("WAV_NOT_16K_MONO")
    if audio.shape[0] < extractor.min_s * FS_HZ:
        raise ValueError("WAV_TOO_SHORT")
    if audio.shape[0] > extractor.max_s * FS_HZ:
        raise ValueError("WAV_TOO_LONG")
    vector = extractor.session.run([EMBEDDING], {AUDIO: np.ascontiguousarray(audio[:, 0])[None]})[0][0]
    norm = float(np.linalg.norm(vector))
    if not np.isfinite(norm) or norm == 0.0:
        raise ValueError("WAV_SILENT")
    return {"model": extractor.name, "dims": extractor.dims, "vector": [float(v) for v in vector / norm]}


def main() -> None:
    cfg = settings()
    extractor = load(cfg)
    # One recording at a time, as asr runs one: the CPU is shared with it.
    lock = threading.Lock()
    body_max = int(extractor.max_s * FS_HZ * 2) + 4096

    class Handler(BaseHTTPRequestHandler):
        def answer(self, status: int, body: dict) -> None:
            raw = json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self) -> None:
            if self.path == "/health":
                self.answer(200, {"model": extractor.name, "dims": extractor.dims})
            else:
                self.answer(404, {"message": "ROUTE_NOT_FOUND"})

        def do_POST(self) -> None:
            if self.path != "/embed":
                self.answer(404, {"message": "ROUTE_NOT_FOUND"})
                return
            size = int(self.headers.get("Content-Length") or 0)
            if size <= 0 or size > body_max:
                self.answer(413 if size > 0 else 400, {"message": "BODY_TOO_LARGE" if size > 0 else "BODY_INVALID"})
                return
            body = self.rfile.read(size)
            try:
                with lock:
                    embedded = embed(extractor, body)
            except ValueError as error:
                self.answer(400, {"message": str(error)})
                return
            except sf.LibsndfileError:
                self.answer(400, {"message": "WAV_INVALID"})
                return
            self.answer(200, embedded)

        def log_message(self, format: str, *args: object) -> None:
            sys.stderr.write(f"speaker: {self.address_string()} {format % args}\n")

    ThreadingHTTPServer(("0.0.0.0", int(cfg["SPEAKER_PORT"])), Handler).serve_forever()


if __name__ == "__main__":
    main()
