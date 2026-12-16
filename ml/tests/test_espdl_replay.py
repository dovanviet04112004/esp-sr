"""srpipe.compress.quant.espdl_replay: the exported file run a step at a time gives the simulated sequence for the ops
of both command nets, of both wake nets and both chips' roundings, and a cache the export should not have put there is
refused."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest

torch = pytest.importorskip("torch")
pytest.importorskip("esp_ppq")

from srpipe.compress.quant import espdl_replay, export_espdl, ptq_espdl  # noqa: E402
from srpipe.core.config import load_yaml  # noqa: E402
from srpipe.tasks.command import ctc  # noqa: E402
from srpipe.tasks.command.ctc import probe, quant  # noqa: E402
from srpipe.tasks.command.ctc.model import encoder  # noqa: E402
from srpipe.tasks.wake.model.tcn import Tcn  # noqa: E402

ZIPFORMER = ctc.configured(["recipe=zipformer"])["model"]
RUNGS = ptq_espdl.ladder(quant.LADDER) | {"equalization": None, "bias_correction": False, "calibration": "minmax"}
STEPS = 4


def small(recipe: dict):
    """The config of a narrow net of two stacks, its graph quantised as a deploy folds it, and normalised features."""
    cfg = load_yaml(ctc.CONFIG)
    cfg["model"] |= recipe | {"width": 32, "ff_width": 48, "pitch_every_layer": True}
    cfg["model"]["stacks"] = [{"layers": 1, "rate": 1, "kernel": 5}, {"layers": 1, "rate": 2, "kernel": 3}]
    cfg["rnnt"] = None
    torch.manual_seed(6)
    net = probe.draw_norm_scales(encoder.build(cfg), *cfg["probe"]["norm_scale"]).eval()
    with torch.no_grad():
        for name, p in net.named_parameters():
            if name.endswith(("bypass", "combine")):
                p.uniform_(0.2, 0.9)
            elif name.endswith(("places", "weights", "pitch.weight")):
                p.normal_(std=0.2)
    net.front = quant.CopiedFront(net.front)
    rng, hops = np.random.default_rng(6), STEPS * cfg["chunk_hops"]
    drawn = [rng.normal(size=(1, encoder.n_dims(cfg), hops)).astype(np.float32) for _ in range(3)]
    return cfg, quant.blend_folded(net), drawn


@pytest.mark.parametrize("chip", ["esp32s3", "esp32s31"])
@pytest.mark.parametrize("recipe", [{}, ZIPFORMER], ids=["multinet", "zipformer"])
def test_the_exported_file_gives_the_simulated_sequence_a_step_at_a_time(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, chip: str, recipe: dict
) -> None:
    monkeypatch.setenv("SRPIPE_CHIP", chip)
    cfg, net, (x, *calib) = small(recipe)
    graph = quant.quantized(net, [torch.from_numpy(c) for c in calib], tmp_path, RUNGS, cfg["esp_ppq_patches"])
    probe.probe_net(graph, "net", cfg["chunk_hops"], cfg, tmp_path, x)
    io = ptq_espdl.io_of(graph)
    x_int8 = ptq_espdl.to_int8(x, io.input_exponent)
    sound = x_int8.astype(np.float32) * np.float32(2.0**io.input_exponent)
    y_int8 = ptq_espdl.to_int8(ptq_espdl.Simulator(graph, cfg["esp_ppq_patches"])(sound), io.output_exponent)
    y_int8[0, 3, -1] += 1
    with pytest.raises(ValueError, match=f"step {STEPS - 1} differs in 1 of"):
        espdl_replay.check(tmp_path / "net" / "net.espdl", graph, x_int8, y_int8, cfg["chunk_hops"])


def test_a_cache_ahead_of_runs_read_whole_is_found_and_no_board_needed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Its shapes fit, so only running the file shows that each run has then a frame of the step before."""
    cfg, net, (x, *calib) = small({"downsampling": "learnt"})
    graph = quant.quantized(net, [torch.from_numpy(c) for c in calib], tmp_path, RUNGS, cfg["esp_ppq_patches"])
    monkeypatch.setattr(export_espdl, "reads_whole_runs", lambda _op: False)
    with pytest.raises(ValueError, match="run as the chip runs it, step 0 differs"):
        probe.probe_net(graph, "net", cfg["chunk_hops"], cfg, tmp_path, x)


@pytest.mark.parametrize("chip", ["esp32s3", "esp32s31"])
@pytest.mark.parametrize("unit", ["relu", "gated"])
def test_a_wake_net_streams_as_it_was_simulated(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, chip: str, unit: str
) -> None:
    """Its first convolution carries a ReLU, which the replay has to take: without it the same file is refused."""
    monkeypatch.setenv("SRPIPE_CHIP", chip)
    torch.manual_seed(8)
    net, rng = Tcn(12, 16, 3, [1, 2, 4], unit=unit).eval(), np.random.default_rng(8)
    x, *calib = (rng.normal(size=(1, 12, 8 * STEPS)).astype(np.float32) for _ in range(4))
    graph = ptq_espdl.quantize(net, [torch.from_numpy(c) for c in calib], tmp_path, ptq_espdl.ladder("wake"))
    io = ptq_espdl.io_of(graph)
    x_int8 = ptq_espdl.to_int8(x, io.input_exponent)
    sound = x_int8.astype(np.float32) * np.float32(2.0**io.input_exponent)
    y_int8 = ptq_espdl.to_int8(ptq_espdl.Simulator(graph)(sound), io.output_exponent)
    built = export_espdl.export(graph, tmp_path / "wake.espdl", streaming_input_shape=[1, 12, 8])
    espdl_replay.check(built, graph, x_int8, y_int8, 8)
    info = built.with_suffix(".info")
    info.write_text(info.read_text(encoding="utf-8").replace("activation = 'Relu'", "activation = 'Linear'"), "utf-8")
    with pytest.raises(ValueError, match="step 0 differs"):
        espdl_replay.check(built, graph, x_int8, y_int8, 8)
