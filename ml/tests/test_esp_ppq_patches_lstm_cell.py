"""esp_ppq_patches.lstm_cell: Silero VAD's LSTM cell and head exported as one LstmCell whose integers are the ops'."""

from __future__ import annotations

import re
from pathlib import Path

import numpy as np
import pytest

torch = pytest.importorskip("torch")
pytest.importorskip("esp_ppq")

from esp_ppq_cases import espdl_graph  # noqa: E402
from srpipe.compress.quant import esp_ppq_patches, export_espdl, ptq_espdl  # noqa: E402
from srpipe.compress.quant.esp_ppq_patches.ops import lstm_cell  # noqa: E402
from srpipe.dsp.spec import silero_front  # noqa: E402
from srpipe.tasks.vad import model, quant  # noqa: E402

PATCHES = ["conv_s16_as_espdl", "gemm_s16_as_espdl", "mul_s16_as_espdl"]
LUT_STEP = 32
CALIB = 8


def random_weights(rng: np.random.Generator) -> dict[str, np.ndarray]:
    """Weights of Silero VAD's body in its ONNX names, drawn at the scale of trained ones."""
    weights = {}
    for k, (cin, cout, _) in enumerate(model.ENCODER):
        weights[f"model.encoder.{k}.reparam_conv.weight"] = rng.normal(0, 0.05, (cout, cin, 3)).astype(np.float32)
        weights[f"model.encoder.{k}.reparam_conv.bias"] = rng.normal(0, 0.1, cout).astype(np.float32)
    for name in ("ih", "hh"):
        weights[f"model.decoder.rnn.weight_{name}"] = rng.normal(0, 0.1, (4 * model.HIDDEN, model.HIDDEN)).astype(
            np.float32
        )
        weights[f"model.decoder.rnn.bias_{name}"] = rng.normal(0, 0.1, 4 * model.HIDDEN).astype(np.float32)
    weights["model.decoder.decoder.2.weight"] = rng.normal(0, 0.2, (1, model.HIDDEN, 1)).astype(np.float32)
    weights["model.decoder.decoder.2.bias"] = np.zeros(1, np.float32)
    return weights


def calibration(net, rng: np.random.Generator) -> list[tuple[torch.Tensor, ...]]:
    """CALIB chunks of random magnitudes, each with the float state the chunks before it leave."""
    h, c = (torch.from_numpy(s) for s in model.zero_state())
    calib = []
    with torch.no_grad():
        for _ in range(CALIB):
            mag = np.abs(rng.normal(0, 2, (silero_front.FRAMES, silero_front.BINS))).astype(np.float32)
            x = torch.from_numpy(model.as_input(mag))
            calib.append((x, h, c))
            _, h, c = net(x, h, c)
    return calib


def on_grid_inputs(graph, calib) -> tuple[np.ndarray, ...]:
    """A chunk's inputs as the board feeds them: magnitudes on their grid, h and c the simulation's own output of
    the chunk before, which a state input reads unquantised."""
    from srpipe.tasks.vad.probe import to_int

    exponent = ptq_espdl.ports_of(graph)[0][0].exponent
    mags = [to_int(chunk[0].numpy(), exponent, 16).astype(np.float32) * np.float32(2.0**exponent) for chunk in calib]
    h, c = model.zero_state()
    _, h, c = ptq_espdl.Simulator(graph, PATCHES).run(mags[0], h, c)
    return mags[1], h, c


@pytest.fixture(scope="module")
def exported(tmp_path_factory) -> dict:
    """The body quantised as the vad branch's W8A16 row, its LSTM's encoder input, and its export with lstm_cell."""
    work = tmp_path_factory.mktemp("lstm_cell")
    rng = np.random.default_rng(41)
    net = model.SileroBody(random_weights(rng)).eval()
    calib = calibration(net, rng)
    ops = quant.graph_ops(net, calib, work, ptq_espdl.ladder(quant.LADDER)["onnx_rtol"])
    narrow = ["/ih/Gemm", "/hh/Gemm"]
    rungs = ptq_espdl.timing_rungs(quant.LADDER) | {
        "int16_ops": [op for op in ops if op not in narrow],
        "w8a16_ops": narrow,
    }
    graph = quant.quantise(net, calib, work, rungs, PATCHES, LUT_STEP)
    test = on_grid_inputs(graph, calib)
    out = {}
    for name, patches in (("plain", PATCHES), ("cell", [*PATCHES, "lstm_cell"])):
        with esp_ppq_patches.applied(patches):
            out[name] = export_espdl.export(
                graph, work / f"{name}.espdl", test_input=test, int16_lut_step=export_espdl.NO_INT16_TABLES
            )
    from esp_ppq.executor.torch import TorchExecutor

    with esp_ppq_patches.applied(PATCHES):
        feed = [torch.from_numpy(np.ascontiguousarray(a)) for a in test]
        encoded = TorchExecutor(graph, device="cpu").forward(inputs=feed, output_names=["/Relu_3_output_0"])[0]
    var = graph.variables["/Relu_3_output_0"]
    config = var.source_op.output_quant_config[var.source_op.outputs.index(var)].dominated_by
    x = np.rint(encoded.detach().numpy().reshape(-1) / float(config.scale)).astype(np.int64)
    return {"plain": out["plain"], "cell": out["cell"], "x": x}


def stored(espdl: Path, name: str, n: int) -> np.ndarray:
    from srpipe.tasks.vad.probe import stored_values

    return np.frombuffer(stored_values(espdl)[name][1][: 2 * n], dtype=np.int16).astype(np.int64)


def cell_of(espdl: Path) -> tuple[list[str], dict, dict]:
    """The LstmCell node's inputs, its attributes and the .espdl's initializers."""
    nodes, tensors = espdl_graph(espdl)
    (inputs,) = [ins for op, ins in nodes.values() if op == lstm_cell.LSTM_CELL]
    line = next(line for line in espdl.with_suffix(".info").read_text().splitlines() if "LstmCell[" in line)
    return inputs, {k: int(v) for k, v in re.findall(r"(\w+) = (-?\d+)", line)}, tensors


def test_lstm_cell_replaces_the_cell_and_head_and_keeps_every_integer(exported: dict) -> None:
    plain_ops = [op for op, _ in espdl_graph(exported["plain"])[0].values()]
    cell_ops = [op for op, _ in espdl_graph(exported["cell"])[0].values()]
    assert lstm_cell.LSTM_CELL not in plain_ops and plain_ops.count("Gemm") == 3
    assert cell_ops.count(lstm_cell.LSTM_CELL) == 1 and set(cell_ops) == {"Conv", lstm_cell.LSTM_CELL}
    inputs, attributes, tensors = cell_of(exported["cell"])
    shifts = {k: attributes[k] for k in lstm_cell.SHIFTS}
    assert attributes["hidden"] == model.HIDDEN and attributes["lut_shift"] == 5
    espdl, hidden = exported["cell"], model.HIDDEN
    state = [stored(espdl, name, hidden) for name in ("h", "c")]
    params = [tensors[n] for n in inputs[3:9]]
    tables = [tensors[n] for n in inputs[9:13]]
    want = [stored(espdl, "p", 1), stored(espdl, "h_next", hidden), stored(espdl, "c_next", hidden)]
    got = lstm_cell.lstm_cell_reference(exported["x"], *state, params, tables, shifts, attributes["lut_shift"])
    assert all(np.array_equal(g, w) for g, w in zip(got, want, strict=True))
    nudged = shifts | {"shift_ih": shifts["shift_ih"] + 1}
    off = lstm_cell.lstm_cell_reference(exported["x"], *state, params, tables, nudged, attributes["lut_shift"])
    assert not all(np.array_equal(g, w) for g, w in zip(off, want, strict=True))


def test_lstm_cell_rounds_half_to_even_where_the_s31_does() -> None:
    assert lstm_cell.rounded(np.array([5, 7, -5]), 1, even=False).tolist() == [3, 4, -2]
    assert lstm_cell.rounded(np.array([5, 7, -5]), 1, even=True).tolist() == [2, 4, -2]
