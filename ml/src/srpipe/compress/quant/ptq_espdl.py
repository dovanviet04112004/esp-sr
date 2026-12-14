"""Step 2 of the path to the chip (KEHOACH 3.14): ESP-PPQ quantises a network's ONNX on rungs 1 and 2, with the int16
layers rung 3 names, under the chip's power-of-two scales, and simulates the int8 graph as the chip computes it.

The simulation runs whole sequences. A causal network streamed from empty caches must give the same int8 at every
hop, and that equality is what the board is held to (E11-T10).
"""

from __future__ import annotations

import math
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path

import numba
import numpy as np
import torch
from torch import nn

from srpipe.compress.quant import esp_ppq_patches, onnx_export
from srpipe.core.config import CONFIGS, chip, deep_merge, load_yaml

BITS = 8
WIDE_BITS = 16
NARROW_WEIGHTS = "w8a16"  # 8-bit weights over 16-bit activations
INT8_MIN, INT8_MAX = -128, 127
LADDER = CONFIGS / "models" / "quant.yaml"
TIMING_ROW = "timing"  # the row of a branch's ladder that make speed times


def target() -> str:
    """ESP-PPQ's target for this process's chip (ADR-0046)."""
    return chip()["name"]


@dataclass(frozen=True)
class Io:
    """The graph's one input and one output with their power-of-two exponents: value = int8 * 2^exponent."""

    input_name: str
    input_exponent: int
    output_name: str
    output_exponent: int


@dataclass(frozen=True)
class Port:
    """One input or output of a graph with the power-of-two exponent its int8 carry: value = int8 * 2^exponent."""

    name: str
    exponent: int


def ladder(branch: str) -> dict:
    """The branch's rungs of configs/models/quant.yaml over the default ones (KEHOACH 3.14)."""
    cfg = load_yaml(LADDER)
    return deep_merge(cfg["default"], cfg["branches"][branch])


def timing_rungs(branch: str) -> dict:
    """The branch's rungs with quant.yaml's timing over them: a graph quick to quantise, whose time on the chip is the
    rungs' own since it depends on the graph's structure alone (KEHOACH 3.14)."""
    return ladder(branch) | load_yaml(LADDER)["timing"]


def at_commit(path: Path, name: str, against: str):
    """The module at path, named name, as it stands at commit against, imported anew beside the one in use; None when
    it reads as it does now, so a branch's same-int8 has nothing to check (KEHOACH 3.14 step 2.4)."""
    import importlib.util
    import subprocess
    import sys
    import tempfile

    here = path.resolve()
    top = subprocess.run(["git", "rev-parse", "--show-toplevel"], cwd=here.parent, capture_output=True, text=True)
    repo = Path(top.stdout.strip()).resolve()
    shown = subprocess.run(["git", "show", f"{against}:{here.relative_to(repo)}"], cwd=repo, capture_output=True)
    if shown.returncode != 0:
        raise ValueError(f"{against}: {shown.stderr.decode().strip()}")
    if shown.stdout == here.read_bytes():
        return None
    with tempfile.TemporaryDirectory() as folder:
        copy = Path(folder) / f"{here.stem}_at_commit.py"
        copy.write_bytes(shown.stdout)
        spec = importlib.util.spec_from_file_location(f"{name}_at_{against}", copy)
        module = importlib.util.module_from_spec(spec)
        # dataclasses look a class's string annotations up in sys.modules under its module's name.
        sys.modules[spec.name] = module
        spec.loader.exec_module(module)
    return module


def same_int8_verdict(found: tuple[int, float] | None, against: str) -> int:
    """Print what a branch's same-int8 found against commit against; the exit status, 1 when a value is off."""
    if found is None:
        print(f"the network code is {against}'s: nothing to check")
        return 0
    print(f"{found[0]} values off between {against} and now, {found[1]} at most")
    return int(found[0] > 0)


class Copies(nn.Module):
    """A one-channel map repeated into count channels."""

    def __init__(self, count: int) -> None:
        super().__init__()
        self.count = count

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return torch.cat([x] * self.count, dim=1)


def per_channel(conv: nn.Conv2d) -> nn.Sequential:
    """conv, one input channel to many, as that channel copied to each output and a depthwise convolution of conv's
    kernels: the same sums, where esp-dl runs a one-channel input at a tenth of a depthwise one's rate."""
    depthwise = nn.Conv2d(
        conv.out_channels,
        conv.out_channels,
        conv.kernel_size,
        stride=conv.stride,
        padding=conv.padding,
        dilation=conv.dilation,
        groups=conv.out_channels,
        bias=conv.bias is not None,
    )
    with torch.no_grad():
        depthwise.weight.copy_(conv.weight)
        if conv.bias is not None:
            depthwise.bias.copy_(conv.bias)
    return nn.Sequential(Copies(conv.out_channels), depthwise)


def one_channel_inputs(model: nn.Module) -> nn.Module:
    """model with each Conv2d of one input channel and several outputs as per_channel."""
    for parent in list(model.modules()):
        for name, m in list(parent.named_children()):
            if isinstance(m, nn.Conv2d) and m.in_channels == 1 and m.out_channels > 1 and m.groups == 1:
                setattr(parent, name, per_channel(m))
    return model


def setting_of(rungs: dict):
    """The ESP-PPQ setting for esp-dl that rungs describe: equalization, bias correction, calibration, int16 layers
    and W8A16 layers."""
    from esp_ppq.api.espdl_interface import get_target_platform
    from esp_ppq.api.setting import QuantizationSettingFactory

    setting = QuantizationSettingFactory.espdl_setting(BITS)
    equalization = rungs["equalization"]
    setting.equalization = equalization is not None
    if equalization is not None:
        setting.equalization_setting.iterations = equalization["iterations"]
        setting.equalization_setting.value_threshold = equalization["value_threshold"]
        setting.equalization_setting.opt_level = equalization["opt_level"]
    setting.bias_correct = rungs["bias_correction"]
    setting.quantize_activation_setting.calib_algorithm = rungs["calibration"]
    for op in rungs["int16_ops"]:
        setting.dispatching_table.append(op, get_target_platform(target(), WIDE_BITS))
    for op in rungs.get("w8a16_ops", []):
        setting.dispatching_table.append(op, get_target_platform(target(), NARROW_WEIGHTS))
    return setting


def quantize(model: nn.Module, calib: list[torch.Tensor], work: Path, rungs: dict):
    """The quantised ESP-PPQ graph of model under rungs, calibrated on batches shaped like calib[0]; work keeps the
    ONNX, held to torch on calib[0]."""
    from esp_ppq.api import espdl_quantize_onnx

    first = calib[0].numpy()
    onnx = onnx_export.checked(model, (first,), work / "graph.onnx", rungs["onnx_rtol"])
    return espdl_quantize_onnx(
        onnx_import_file=str(onnx),
        espdl_export_file=str(work / "graph.espdl"),
        calib_dataloader=calib,
        calib_steps=len(calib),
        input_shape=[list(first.shape)],
        target=target(),
        num_of_bits=BITS,
        collate_fn=lambda batch: batch.to("cpu"),
        setting=setting_of(rungs),
        device="cpu",
        error_report=False,
        skip_export=True,
        verbose=0,
    )


def quantize_named(
    model: nn.Module,
    calib: list[tuple[torch.Tensor, ...]],
    work: Path,
    rungs: dict,
    inputs: list[str],
    outputs: list[str],
):
    """quantize for a network of several inputs and outputs, exported to ONNX under the names given, so the chip
    finds each tensor by name; calibrated on tuples shaped like calib[0]."""
    from esp_ppq.api import espdl_quantize_onnx

    first = tuple(t.numpy() for t in calib[0])
    onnx = onnx_export.checked(model, first, work / "graph.onnx", rungs["onnx_rtol"], inputs, outputs)
    return espdl_quantize_onnx(
        onnx_import_file=str(onnx),
        espdl_export_file=str(work / "graph.espdl"),
        calib_dataloader=calib,
        calib_steps=len(calib),
        input_shape=[list(t.shape) for t in calib[0]],
        target=target(),
        num_of_bits=BITS,
        collate_fn=lambda batch: [t.to("cpu") for t in batch],
        setting=setting_of(rungs),
        device="cpu",
        error_report=False,
        skip_export=True,
        verbose=0,
    )


def exponent_of(config) -> int:
    """log2 of a tensor quantisation scale, which esp-dl requires to be a power of two."""
    scale = float(config.scale)
    exponent = round(math.log2(scale))
    if 2.0**exponent != scale:
        raise ValueError(f"scale {scale} is not a power of two")
    return exponent


def ends_of(graph) -> tuple[str, object, str, object]:
    """The name and quantisation config of a single-input, single-output graph's input, then of its output."""
    ((in_name, var_in),) = graph.inputs.items()
    ((out_name, var_out),) = graph.outputs.items()
    consumer, producer = var_in.dest_ops[0], var_out.source_op
    in_config = consumer.input_quant_config[consumer.inputs.index(var_in)]
    return in_name, in_config, out_name, producer.output_quant_config[producer.outputs.index(var_out)]


def io_of(graph) -> Io:
    """Input and output of a single-input, single-output graph, with the exponents their int8 carry."""
    in_name, in_config, out_name, out_config = ends_of(graph)
    return Io(in_name, exponent_of(in_config), out_name, exponent_of(out_config))


def io_bits(graph) -> tuple[int, int]:
    """Bits of a single-input, single-output graph's input and output: 16 where a layer at either end went int16."""
    _, in_config, _, out_config = ends_of(graph)
    return in_config.num_of_bits, out_config.num_of_bits


def ports_of(graph) -> tuple[list[Port], list[Port]]:
    """Every input at the exponent its first reader takes and every output at its producer's, in the graph's order."""

    def read(var) -> int:
        reader = var.dest_ops[0]
        return exponent_of(reader.input_quant_config[reader.inputs.index(var)])

    def written(var) -> int:
        producer = var.source_op
        return exponent_of(producer.output_quant_config[producer.outputs.index(var)])

    inputs = [Port(name, read(var)) for name, var in graph.inputs.items()]
    return inputs, [Port(name, written(var)) for name, var in graph.outputs.items()]


def to_int8(x: np.ndarray, exponent: int) -> np.ndarray:
    return np.clip(np.rint(x / 2.0**exponent), INT8_MIN, INT8_MAX).astype(np.int8)


@numba.njit(cache=True)
def _fake_quant(x: np.ndarray, scale, offset, low, high, half_even: bool) -> np.ndarray:
    out = np.empty_like(x)
    for i in range(x.size):
        v = x[i] / scale
        r = (np.rint(v) if half_even else np.floor(v + np.float32(0.5))) + offset
        if r < low:
            r = low
        elif r > high:
            r = high
        out[i] = (r - offset) * scale
    return out


@contextmanager
def fused_fake_quant() -> Iterator[None]:
    """ESP-PPQ's tensorwise quantise and dequantise in one float32 pass, the same IEEE operations in the same order
    as its torch ops, so the same bits: for inference on the CPU under one scale with half-even or half-up rounding,
    ESP-PPQ's own pass otherwise."""
    from esp_ppq.core import RoundingPolicy
    from esp_ppq.quantization.qfunction import linear

    kept = linear.TensorwiseLinearQuantImpl.__dict__["forward"]
    fused = {RoundingPolicy.ROUND_HALF_EVEN: True, RoundingPolicy.ROUND_HALF_UP: False}

    def forward(ctx, tensor, scales, offsets, quant_min, quant_max, rounding):
        if (
            torch.is_grad_enabled()
            or tensor.device.type != "cpu"
            or tensor.dtype != torch.float32
            or scales.numel() != 1
            or offsets.numel() != 1
            or rounding not in fused
        ):
            return kept.__func__(ctx, tensor, scales, offsets, quant_min, quant_max, rounding)
        x = tensor.detach().contiguous().view(-1).numpy()
        bounds = np.float32(quant_min), np.float32(quant_max)
        y = _fake_quant(x, np.float32(scales.item()), np.float32(offsets.item()), *bounds, fused[rounding])
        return torch.from_numpy(y).view(tensor.shape)

    linear.TensorwiseLinearQuantImpl.forward = staticmethod(forward)
    try:
        yield
    finally:
        linear.TensorwiseLinearQuantImpl.forward = kept


class Simulator:
    """The quantised graph run by ESP-PPQ's executor on whole sequences, under the ESP-PPQ fixes its branch names: the
    numbers the chip computes."""

    def __init__(self, graph, patches: Sequence[str] = ()) -> None:
        from esp_ppq.executor.torch import TorchExecutor

        self.executor, self.patches = TorchExecutor(graph=graph, device="cpu"), list(patches)

    def __call__(self, x: np.ndarray) -> np.ndarray:
        (out,) = self.run(x)
        return out

    def run(self, *xs: np.ndarray) -> list[np.ndarray]:
        """Every output of a graph of several inputs, given in the graph's order."""
        tensors = [torch.from_numpy(np.ascontiguousarray(x, dtype=np.float32)) for x in xs]
        with esp_ppq_patches.applied(self.patches), fused_fake_quant():
            outs = self.executor.forward(inputs=tensors)
        return [out.detach().cpu().numpy() for out in outs]


def same_integers(
    nets: Sequence[nn.Module], calib: list[torch.Tensor], inputs: list[np.ndarray], rungs: dict, patches: Sequence[str]
) -> tuple[int, float]:
    """How many of the simulated outputs of nets, each quantised under rungs and patches on calib, differ from the
    first net's on inputs, and by how much at most, every output of a graph of several counted: (0, 0.0) when a
    rewrite between them keeps every integer, the check step 2.4 of KEHOACH 3.14's procedure asks of a rewrite of the
    network."""
    import tempfile

    outs = []
    for net in nets:
        with esp_ppq_patches.applied(patches), tempfile.TemporaryDirectory() as work:
            graph = quantize(net, calib, Path(work), rungs)
        sim = Simulator(graph, patches)
        outs.append(np.stack([np.concatenate([o.ravel() for o in sim.run(x)]) for x in inputs]))
    first, rest = outs[0], outs[1:]
    off = sum(int((first != other).sum()) for other in rest)
    return off, max((float(np.abs(first - other).max()) for other in rest), default=0.0)
