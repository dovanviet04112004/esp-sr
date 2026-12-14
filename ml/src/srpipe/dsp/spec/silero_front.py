"""Front end of the vad network Silero VAD, what dsp_spec/silero_front computes for the chip (KEHOACH 3.10).

A call takes one 512-sample chunk behind the previous chunk's 64-sample tail, zeros before the stream, and reflects
64 samples past its end, as Silero's ONNX graph pads; four frames of 256 points at a 128-sample step, each under the
pinned model's window, through the radix-4 FFT of dsp_spec; the magnitude of bins 0 to 128. float32, every step as
dsp_spec/silero_front.c takes it, so the two match bit for bit.
"""

from __future__ import annotations

import numpy as np

from srpipe.dsp.spec import fft

CHUNK_SAMPLES = 512
CONTEXT_SAMPLES = 64
PAD_SAMPLES = 64
WINDOW_POINTS = 256
STEP_SAMPLES = 128
FRAMES = 4
BINS = WINDOW_POINTS // 2 + 1
FRAME_SAMPLES = CONTEXT_SAMPLES + CHUNK_SAMPLES + PAD_SAMPLES


def window_of(basis: np.ndarray) -> np.ndarray:
    """The window of Silero's STFT basis (2 * BINS, 1, WINDOW_POINTS): its DC row, cos 0 being one."""
    if basis.shape != (2 * BINS, 1, WINDOW_POINTS):
        raise ValueError(f"STFT basis of shape {basis.shape}, the front end reads ({2 * BINS}, 1, {WINDOW_POINTS})")
    return np.ascontiguousarray(basis[0, 0], dtype=np.float32)


def padded(context: np.ndarray, chunk: np.ndarray) -> np.ndarray:
    """The FRAME_SAMPLES the graph reads: context, chunk, then the chunk's end reflected without its last sample."""
    heard = np.concatenate([context, chunk]).astype(np.float32)
    return np.concatenate([heard, heard[-2 : -2 - PAD_SAMPLES : -1]])


def magnitudes(frame: np.ndarray, window: np.ndarray) -> np.ndarray:
    """(FRAMES, BINS) magnitudes of one padded frame."""
    starts = np.arange(FRAMES) * STEP_SAMPLES
    pieces = np.stack([frame[s : s + WINDOW_POINTS] for s in starts]).astype(np.float32)
    bins = fft.forward(pieces * window)
    return np.sqrt(np.square(bins.real) + np.square(bins.imag))


class Front:
    """The front end over a stream, one chunk a call, as the chip keeps its context between calls."""

    def __init__(self, window: np.ndarray) -> None:
        self.window = np.asarray(window, dtype=np.float32)
        self.reset()

    def reset(self) -> None:
        self.context = np.zeros(CONTEXT_SAMPLES, dtype=np.float32)

    def step(self, chunk: np.ndarray) -> np.ndarray:
        if len(chunk) != CHUNK_SAMPLES:
            raise ValueError(f"a chunk of {len(chunk)} samples, the front end takes {CHUNK_SAMPLES}")
        frame = padded(self.context, chunk)
        self.context = frame[CHUNK_SAMPLES : CHUNK_SAMPLES + CONTEXT_SAMPLES].copy()
        return magnitudes(frame, self.window)


def stream(samples: np.ndarray, window: np.ndarray) -> np.ndarray:
    """(chunks, FRAMES, BINS) magnitudes of each whole chunk of float samples, the context from zeros."""
    front = Front(window)
    x = np.asarray(samples, dtype=np.float32)
    return np.stack([front.step(x[k : k + CHUNK_SAMPLES]) for k in range(0, len(x) - CHUNK_SAMPLES + 1, CHUNK_SAMPLES)])
