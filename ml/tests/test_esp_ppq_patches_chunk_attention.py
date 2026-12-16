"""esp_ppq_patches.ops.chunk_attention: a ctc layer's attention as two ops that work in integers alone, the same ones
the exported file gives when it is run a chunk at a time, and close to the float softmax."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest

torch = pytest.importorskip("torch")
pytest.importorskip("esp_ppq")

from esp_ppq.executor.torch import TorchExecutor  # noqa: E402
from torch import nn  # noqa: E402

from esp_ppq_cases import RUNGS, espdl_graph  # noqa: E402
from srpipe.compress.quant import esp_ppq_patches, espdl_replay, export_espdl, ptq_espdl  # noqa: E402
from srpipe.compress.quant.esp_ppq_patches.ops import chunk_attention as patch  # noqa: E402
from srpipe.tasks.command.ctc.model import attention  # noqa: E402

SPEC = {"heads": 2, "query": 8, "value": 6, "place": 2, "code": 8, "hidden": 0.5, "context_chunks": 3}
WIDTH, FRAMES, STEPS = 16, 4, 6
PATCHES = ["chunk_attention", "lean_transposes", "lean_quantizers"]
PLAIN = RUNGS | {"calibration": "minmax", "bias_correction": False, "equalization": None}


class Attended(nn.Module):
    """Two convolutions with a layer's shared attention between them, all three of its readers."""

    def __init__(self) -> None:
        super().__init__()
        self.front, self.back = nn.Conv1d(WIDTH, WIDTH, 1), nn.Conv1d(WIDTH, 8, 1)
        self.shared = attention.SharedAttention(WIDTH, SPEC, FRAMES)
        with torch.no_grad():
            self.shared.weights.proj.weight.mul_(4.0)
            self.shared.weights.places.weight.mul_(20.0)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        x = self.front(x)
        weights = self.shared.weights(x)
        y = x + self.shared.nonlinear(x, weights)
        y = y + self.shared.first(y, weights)
        return self.back(y + self.shared.second(y, weights))


def quantised(tmp_path: Path):
    torch.manual_seed(9)
    rng = np.random.default_rng(9)
    calib = [torch.from_numpy(rng.normal(size=(1, WIDTH, STEPS * FRAMES)).astype(np.float32)) for _ in range(3)]
    model = Attended().eval()
    with esp_ppq_patches.applied(PATCHES):
        return model, calib, ptq_espdl.quantize(model, calib, tmp_path, PLAIN)


@pytest.mark.parametrize("chip", ["esp32s3", "esp32s31"])
def test_the_attention_is_two_ops_whose_file_gives_the_simulated_sequence(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, chip: str
) -> None:
    monkeypatch.setenv("SRPIPE_CHIP", chip)
    model, calib, graph = quantised(tmp_path)
    kinds = [op.type for op in graph.topological_sort()]
    assert kinds.count("ChunkWeights") == 1 and kinds.count("ChunkAttend") == 3
    assert not {"Softmax", "Einsum", "Concat", "Pad", "Split"} & set(kinds)
    io = ptq_espdl.io_of(graph)
    x_int8 = ptq_espdl.to_int8(calib[0].numpy(), io.input_exponent)
    on_grid = x_int8.astype(np.float32) * np.float32(2.0**io.input_exponent)
    y = ptq_espdl.Simulator(graph, PATCHES)(on_grid)
    with torch.no_grad():
        wanted = model(torch.from_numpy(on_grid)).numpy()
    assert np.abs(y - wanted).max() < 0.1 * np.abs(wanted).max()
    with esp_ppq_patches.applied(PATCHES):
        path = export_espdl.export(graph, tmp_path / "net.espdl", streaming_input_shape=[1, WIDTH, FRAMES])
    y_int8 = ptq_espdl.to_int8(y, io.output_exponent)
    espdl_replay.check(path, graph, x_int8, y_int8, FRAMES)
    nodes, tensors = espdl_graph(path)
    _, places, table = next(inputs for op, inputs in nodes.values() if op == "ChunkWeights")
    window = (SPEC["context_chunks"] + 1) * FRAMES
    assert tensors[places].shape == (FRAMES, SPEC["heads"], window, SPEC["place"]) and tensors[places].dtype == np.int16
    assert tensors[table].shape == (patch.TABLE_SIZE,) and tensors[table][0] == 2**15 - 1


def test_a_replay_that_forgets_the_chunks_before_is_refused(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _, calib, graph = quantised(tmp_path)
    io = ptq_espdl.io_of(graph)
    x_int8 = ptq_espdl.to_int8(calib[0].numpy(), io.input_exponent)
    y = ptq_espdl.Simulator(graph, PATCHES)(x_int8.astype(np.float32) * np.float32(2.0**io.input_exponent))
    with esp_ppq_patches.applied(PATCHES):
        path = export_espdl.export(graph, tmp_path / "net.espdl", streaming_input_shape=[1, WIDTH, FRAMES])
    keep = espdl_replay.Replay.behind

    def forgetful(self, name: str, x: np.ndarray, axis: int, past: int) -> np.ndarray:
        self.kept.clear()
        return keep(self, name, x, axis, past)

    monkeypatch.setattr(espdl_replay.Replay, "behind", forgetful)
    with pytest.raises(ValueError, match="step 1 differs"):
        espdl_replay.check(path, graph, x_int8, ptq_espdl.to_int8(y, io.output_exponent), FRAMES)


def test_integer_weights_are_the_softmax_within_a_step_of_its_table() -> None:
    """Scores a few nats apart on the grid of two int8 maps: each weight within half a step of the table, 1.6%, of the
    float one, and within rounding of it where the float one is small; one score far ahead takes the row."""
    rng = np.random.default_rng(4)
    scores = torch.from_numpy(rng.normal(0, 400, (50, 72)).round().astype(np.int64))
    got = patch.integer_weights(scores, -8).double() / 2**patch.WEIGHT_BITS
    want = (scores.double() * 2.0**-8).softmax(-1)
    assert float(((got - want).abs() - 0.04 * want).max()) < 2.0**-15
    assert float((got.sum(-1) - 1).abs().max()) < 72 * 2.0**-16
    scores[0, 5] = 2**20
    alone = patch.integer_weights(scores[:1], -8)[0]
    assert int(alone[5]) == 2**15 - 1 and int(alone.sum()) == 2**15 - 1


def test_the_keys_learn_on_the_int8_graph(tmp_path: Path) -> None:
    from srpipe.compress.quant import qat_espdl

    _, calib, graph = quantised(tmp_path)
    (op,) = [op for op in graph.operations.values() if op.type == "ChunkWeights"]
    table, keys = op.inputs[1].value, op.inputs[0].source_op.inputs[1].value
    with esp_ppq_patches.applied(PATCHES):
        qat_espdl.Trainable(graph, "cpu")(calib[0]).pow(2).mean().backward()
    for learnt in (table, keys):
        assert bool(torch.isfinite(learnt.grad).all()) and float(learnt.grad.abs().max()) > 0


def test_the_float_graph_is_the_net(tmp_path: Path) -> None:
    import onnx
    import onnxsim
    from esp_ppq.api.interface import load_onnx_graph

    from srpipe.compress.quant import onnx_export

    torch.manual_seed(2)
    model, x = Attended().eval(), torch.randn(1, WIDTH, STEPS * FRAMES)
    path = onnx_export.checked(model, (x.numpy(),), tmp_path / "net.onnx", RUNGS["onnx_rtol"])
    onnx.save(onnxsim.simplify(onnx.load(path))[0], path)
    with esp_ppq_patches.applied(PATCHES):
        got = TorchExecutor(load_onnx_graph(str(path)), device="cpu").forward(inputs=[x])[0]
    with torch.no_grad():
        torch.testing.assert_close(got, model(x), atol=1e-5, rtol=1e-4)
