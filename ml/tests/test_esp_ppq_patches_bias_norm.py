"""esp_ppq_patches.ops.bias_norm: Zipformer's BiasNorm as one op, summed on integers as the chip sums it."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest

torch = pytest.importorskip("torch")
pytest.importorskip("esp_ppq")

from esp_ppq.executor.torch import TorchExecutor  # noqa: E402
from torch import nn  # noqa: E402

from esp_ppq_cases import RUNGS, espdl_graph, exponent, fused  # noqa: E402
from srpipe.compress.quant import esp_ppq_patches, export_espdl, ptq_espdl  # noqa: E402
from srpipe.compress.quant.esp_ppq_patches.ops import bias_norm  # noqa: E402
from srpipe.tasks.command.ctc.model import encoder  # noqa: E402

WIDTH, FRAMES, EPS = 160, 1024, 1e-5
PATCHES = ["bias_norm", "rmsnorm_as_espdl", "lean_transposes", "lean_quantizers"]
PLAIN = RUNGS | {"calibration": "minmax", "bias_correction": False}


class Normed(nn.Module):
    """A norm between two convolutions, its scale one number a channel as a folded blend leaves it."""

    def __init__(self, norm: str) -> None:
        super().__init__()
        self.front, self.back = nn.Conv1d(WIDTH, WIDTH, 1), nn.Conv1d(WIDTH, WIDTH, 1)
        self.norm = encoder.NORMS[norm](WIDTH, EPS)
        if norm == "bias":
            nn.init.normal_(self.norm.bias, std=0.8)
        self.norm.fold(torch.linspace(0.2, 1.0, WIDTH))

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.back(self.norm(self.front(x)))


def quantised(tmp_path: Path, norm: str, patches: list[str], rungs: dict = PLAIN):
    torch.manual_seed(3)
    rng = np.random.default_rng(3)
    # Frames from faint to loud, so that the bias weighs little in some and much in others.
    loud = np.geomspace(0.05, 4.0, FRAMES)
    calib = [torch.from_numpy((rng.normal(0, 1, (1, WIDTH, FRAMES)) * loud).astype(np.float32)) for _ in range(2)]
    model = Normed(norm).eval()
    with esp_ppq_patches.applied(patches):
        return model, calib, ptq_espdl.quantize(model, calib, tmp_path, rungs)


def norm_of(graph):
    (op,) = [op for op in graph.operations.values() if op.type == "RMSNormalization"]
    return op


def on_chip(q: np.ndarray, scale, bias, e_in: int, e_bias: int, e_out: int, half_even: bool) -> np.ndarray:
    """espdl_bias_norm.cpp's steps over q [frames, channels] in their order: the squares summed in uint32, fmaf,
    sqrtf, the division, then esp-dl's rms_norm, half up on the S3 and half to even on the S31."""
    f = np.float32
    apart = (q.astype(np.int64) << (e_in - e_bias)) - bias.astype(np.int64)
    squares = (apart**2).sum(-1, keepdims=True)
    assert squares.max() < 2**32
    per_value = f(1) / f(q.shape[-1]) * (f(2.0**e_bias) * f(2.0**e_bias))
    total = fused(squares.astype(f), np.full(squares.shape, per_value), np.full(squares.shape, f(EPS)))
    rms = f(1) / np.sqrt(total) * f(2.0 ** (e_in - e_out))
    v = q.astype(f) * rms * scale
    return np.clip(np.round(v) if half_even else np.floor(v + f(0.5)), -128, 127)


@pytest.mark.parametrize(("chip", "half_even"), [("esp32s3", False), ("esp32s31", True)])
def test_bias_norm_is_exported_as_one_op_whose_integers_give_the_simulated_output(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, chip: str, half_even: bool
) -> None:
    monkeypatch.setenv("SRPIPE_CHIP", chip)
    model, calib, graph = quantised(tmp_path, "bias", PATCHES)
    op = norm_of(graph)
    assert len(op.inputs) == 3
    with esp_ppq_patches.applied(PATCHES):
        x, y = TorchExecutor(graph, device="cpu").forward(
            inputs=calib[0], output_names=[op.inputs[0].name, op.outputs[0].name]
        )
        path = export_espdl.export(graph, tmp_path / "normed.espdl")
    nodes, tensors = espdl_graph(path)
    assert [kind for kind, _ in nodes.values()] == ["Conv", "BiasNorm", "Conv"]
    given, scale, bias = next(inputs for kind, inputs in nodes.values() if kind == "BiasNorm")
    info = path.with_suffix(".info").read_text()
    e_in, e_out = exponent(info, given), exponent(info, op.outputs[0].name)
    e_bias = int(info.split(f"%{bias}, shape: ")[1].split("exponents: [")[1].split("]")[0])
    assert tensors[bias].dtype == np.int16 and e_in - e_bias > 0
    np.testing.assert_allclose(tensors[bias] * 2.0**e_bias, model.norm.bias.detach(), atol=2.0 ** (e_bias - 1))

    q = (x.numpy()[0] * 2.0**-e_in).astype(np.int64)
    want = y.numpy()[0] * 2.0**-e_out
    got = on_chip(q, tensors[scale], tensors[bias], e_in, e_bias, e_out, half_even)
    assert np.array_equal(got, want)
    for wrong in (np.zeros_like(tensors[bias]), -tensors[bias]):
        assert not np.array_equal(on_chip(q, tensors[scale], wrong, e_in, e_bias, e_out, half_even), want)


def test_the_bias_sits_on_the_finest_grid_whose_worst_frame_fits_the_chips_sum() -> None:
    for spread in (0.0, 1.0, 60.0, 900.0):
        bias = torch.linspace(-spread, spread, WIDTH) * 2.0**-4
        steps, shift = bias_norm.bias_on_grid(bias, 2.0**-4)

        def worst(shift: int, at: torch.Tensor = bias) -> float:
            b = torch.round(at.double() * 2**4 * 2**shift)
            return float(torch.maximum((b + 128 * 2**shift).abs(), (b - 127 * 2**shift).abs()).pow(2).sum())

        assert worst(shift) < 2**32 and (shift == bias_norm.FINEST_SHIFT or worst(shift + 1) >= 2**32)
        assert torch.equal(steps, torch.round(bias.double() * 2**4 * 2**shift))
    with pytest.raises(ValueError, match="overflows BiasNorm"):
        bias_norm.bias_on_grid(torch.full((WIDTH,), 6000.0), 1.0)


def test_the_bias_learns_on_the_int8_graph(tmp_path: Path) -> None:
    from srpipe.compress.quant import qat_espdl

    _, calib, graph = quantised(tmp_path, "bias", PATCHES)
    bias = norm_of(graph).inputs[2].value
    with esp_ppq_patches.applied(PATCHES):
        trainable = qat_espdl.Trainable(graph, "cpu")
        trainable(calib[0]).pow(2).mean().backward()
    assert bool(torch.isfinite(bias.grad).all()) and float(bias.grad.abs().max()) > 0


def test_a_norm_without_a_bias_runs_as_it_does_without_the_patch(tmp_path: Path) -> None:
    _, calib, graph = quantised(tmp_path / "a", "rms", PATCHES)
    assert len(norm_of(graph).inputs) == 2
    _, _, before = quantised(tmp_path / "b", "rms", PATCHES[1:])
    x = calib[1].numpy()
    got, want = ptq_espdl.Simulator(graph, PATCHES)(x), ptq_espdl.Simulator(before, PATCHES[1:])(x)
    assert np.array_equal(got, want)
    with esp_ppq_patches.applied(PATCHES):
        path = export_espdl.export(graph, tmp_path / "plain.espdl")
    assert [kind for kind, _ in espdl_graph(path)[0].values()] == ["Conv", "RMSNormalization", "Conv"]


def test_a_bias_norm_at_16_bits_is_refused_at_export(tmp_path: Path) -> None:
    _, _, graph = quantised(tmp_path / "a", "bias", PATCHES)
    wide = PLAIN | {"int16_ops": [norm_of(graph).name]}
    _, _, graph = quantised(tmp_path / "b", "bias", PATCHES, wide)
    with esp_ppq_patches.applied(PATCHES), pytest.raises(ValueError, match="int8 to int8 alone"):
        export_espdl.export(graph, tmp_path / "wide.espdl")
