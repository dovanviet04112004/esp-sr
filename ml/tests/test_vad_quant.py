"""The vad branch (KEHOACH 3.10): silero_front pads, carries its context and windows as Silero's graph does and
matches a direct DFT, a shifted window failing it; the board's window cut on the talker's own vad keeps every clip
alone and whole, on no vad loses every clip; a chunk's value reaches the hops from its last one, as nhan_task decides,
not the hops it covers; the front end and rewrite match onnxruntime on the pinned model, a nudged weight failing it."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest

from srpipe.dsp.spec import silero_front as sf

RTOL = 1e-5


def hann(n: int) -> np.ndarray:
    return (0.5 - 0.5 * np.cos(2.0 * np.pi * np.arange(n) / n)).astype(np.float32)


def direct(frame: np.ndarray, window: np.ndarray) -> np.ndarray:
    """|DFT| of each frame under window, in float64, as the convolution of Silero's graph would sum it."""
    starts = np.arange(sf.FRAMES) * sf.STEP_SAMPLES
    pieces = np.stack([frame[s : s + sf.WINDOW_POINTS] for s in starts]).astype(np.float64) * window
    return np.abs(np.fft.rfft(pieces, axis=-1))


def test_padded_reflects_without_the_last_sample_and_the_context_carries() -> None:
    x = np.arange(3 * sf.CHUNK_SAMPLES, dtype=np.float32)
    frame = sf.padded(np.zeros(sf.CONTEXT_SAMPLES, np.float32), x[: sf.CHUNK_SAMPLES])
    heard = np.concatenate([np.zeros(sf.CONTEXT_SAMPLES, np.float32), x[: sf.CHUNK_SAMPLES]])
    assert np.array_equal(frame, np.pad(heard, (0, sf.PAD_SAMPLES), mode="reflect"))
    front = sf.Front(hann(sf.WINDOW_POINTS))
    front.step(x[: sf.CHUNK_SAMPLES])
    assert np.array_equal(front.context, x[sf.CHUNK_SAMPLES - sf.CONTEXT_SAMPLES : sf.CHUNK_SAMPLES])


def test_magnitudes_match_a_direct_dft_and_a_shifted_window_does_not() -> None:
    rng = np.random.default_rng(3)
    frame = rng.uniform(-0.5, 0.5, sf.FRAME_SAMPLES).astype(np.float32)
    window = hann(sf.WINDOW_POINTS)
    want = direct(frame, window)
    got = sf.magnitudes(frame, window)
    assert got.shape == (sf.FRAMES, sf.BINS)
    assert np.abs(got - want).max() <= RTOL * want.max()
    shifted = sf.magnitudes(frame, np.roll(window, 1))
    assert np.abs(shifted - want).max() > RTOL * want.max()


def test_stream_runs_one_chunk_a_call_from_zero_context() -> None:
    rng = np.random.default_rng(4)
    x = rng.uniform(-0.5, 0.5, 4 * sf.CHUNK_SAMPLES + 100).astype(np.float32)
    window = hann(sf.WINDOW_POINTS)
    out = sf.stream(x, window)
    assert out.shape == (4, sf.FRAMES, sf.BINS)
    context = x[sf.CHUNK_SAMPLES - sf.CONTEXT_SAMPLES : sf.CHUNK_SAMPLES]
    second = sf.magnitudes(sf.padded(context, x[sf.CHUNK_SAMPLES : 2 * sf.CHUNK_SAMPLES]), window)
    assert np.array_equal(out[1], second)


def test_window_of_reads_the_dc_row_and_refuses_another_shape() -> None:
    n = np.arange(sf.WINDOW_POINTS)
    k = np.arange(sf.BINS)[:, None]
    w = hann(sf.WINDOW_POINTS)
    basis = np.concatenate([w * np.cos(2 * np.pi * k * n / sf.WINDOW_POINTS), -w * np.sin(2 * np.pi * k * n / 256)])
    assert np.array_equal(sf.window_of(basis[:, None, :].astype(np.float32)), w)
    with pytest.raises(ValueError):
        sf.window_of(basis[:, None, :-1])


def _session(vad_gap_hops: int = 200):
    from srpipe.tasks.vad.quant import Session

    hops = 6 * vad_gap_hops
    heard = np.zeros(hops, dtype=bool)
    clips = []
    for start in range(vad_gap_hops, hops - vad_gap_hops, vad_gap_hops):
        heard[start : start + 50] = True
        clips.append((start - 5, start + 55))
    return Session(np.zeros(hops * 256, np.int16), np.zeros(hops, np.int8), heard, clips, "none")


def test_window_figures_keep_every_clip_on_the_talkers_vad_and_lose_every_clip_on_none() -> None:
    pytest.importorskip("torch")
    from srpipe.tasks.vad.quant import window_figures

    q = {"late_hops": 15, "long_s": 12.0}
    s = _session()
    right = window_figures([s], [s.heard], q)
    assert right["missed"] == 0.0 and right["whole"] == 1.0 and right["merged"] == 0.0
    none = window_figures([s], [np.zeros_like(s.heard)], q)
    assert none["missed"] == 1.0 and none["whole"] == 0.0


def test_per_hop_gives_a_chunk_from_its_last_hop_as_nhan_task_decides() -> None:
    pytest.importorskip("torch")
    from srpipe.tasks.vad.quant import per_hop

    chunks = np.array([0.25, 0.5, 0.75], np.float32)
    assert np.array_equal(per_hop(chunks, 7), [0.0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75])
    assert np.array_equal(per_hop(chunks, 6), [0.0, 0.25, 0.25, 0.5, 0.5, 0.75])
    assert not np.array_equal(per_hop(chunks, 6), np.repeat(chunks, 2))


def test_the_front_end_and_rewrite_match_onnxruntime_and_a_nudged_weight_does_not(tmp_path: Path) -> None:
    pytest.importorskip("silero_vad")
    pytest.importorskip("onnxruntime")
    onnx = pytest.importorskip("onnx")
    from onnx import numpy_helper

    from srpipe.core.config import CONFIGS, load_yaml
    from srpipe.tasks.vad import quant

    cfg = load_yaml(CONFIGS / "models" / "vad.yaml")
    found = quant.source_file(cfg)
    assert quant.sha256(found) == cfg["source"]["sha256"]
    assert quant.rewrite_gap(found, 60) <= cfg["rewrite_rtol"]
    graph = onnx.load(str(found))
    for t in graph.graph.initializer:
        if t.name == "model.encoder.0.reparam_conv.bias":
            bias = numpy_helper.to_array(t).copy()
            bias[0] += 1.0
            t.CopyFrom(numpy_helper.from_array(bias, t.name))
    nudged = tmp_path / "nudged.onnx"
    onnx.save(graph, str(nudged))
    # The nudged weight reaches only the rewrite: onnxruntime reads the pinned graph, the rewrite the nudged one.
    import shutil

    pinned = tmp_path / "pinned.onnx"
    shutil.copyfile(found, pinned)
    from srpipe.tasks.vad import model

    original = model.onnx_weights
    model.onnx_weights = lambda path: original(nudged)
    try:
        assert quant.rewrite_gap(pinned, 60) > cfg["rewrite_rtol"]
    finally:
        model.onnx_weights = original
