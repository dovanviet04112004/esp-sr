"""Step 4's other check before flashing (KEHOACH 3.14): a streamed .espdl run on integers a step at a time, from the
file itself, in the layout and with the rounding of the chip, its caches carried from step to step, and held to
ESP-PPQ's simulation of the whole sequence. What the export adds after the simulation, caches, layouts, requantisations,
shows only here or on a board. It knows the ops the streamed nets are exported as and refuses any other."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import torch

from srpipe.compress.quant import espdl_shapes
from srpipe.compress.quant.esp_ppq_patches import rms_like_espdl
from srpipe.compress.quant.esp_ppq_patches.ops.chunk_attention import STEPS_PER_NAT, WEIGHT_BITS

LANES = 16  # outputs ESP-PPQ interleaves innermost in an int8 filter
HEAD_BYTES = 16  # of an .espdl, ahead of its FlatBuffer
DTYPES = {1: np.float32, 3: np.int8, 5: np.int16, 6: np.int32, 7: np.int64}
TABLED = {"Swish", "Sigmoid", "Tanh"}
NORMS = {"RMSNormalization", "BiasNorm"}


def initializers(espdl: Path) -> dict[str, np.ndarray]:
    """The constants of an .espdl by name, in the order of their bytes in the file."""
    import flatbuffers
    from esp_ppq.parser.espdl.FlatBuffers.Dl import Model

    graph, found = Model.Model.GetRootAs(espdl.read_bytes()[HEAD_BYTES:], 0).Graph(), {}
    for i in range(graph.InitializerLength()):
        t = graph.Initializer(i)
        dims = [int(d) for d in t.DimsAsNumpy()]
        start = t._tab.Vector(flatbuffers.number_types.UOffsetTFlags.py_type(t._tab.Offset(20)))
        raw = bytes(t._tab.Bytes[start : start + 16 * t.RawDataLength()])
        found[t.Name().decode()] = np.frombuffer(raw, DTYPES[t.DataType()])[: int(np.prod(dims))].reshape(dims)
    return found


def filters(stored: np.ndarray, group: int) -> np.ndarray:
    """A convolution's (outputs, taps x inputs) weights from the layout ResetParamLayoutPattern gives them: LANES
    outputs interleaved innermost, then the rest an output at a time, or a tap at a time when depthwise."""
    n = stored.shape[-1] if group == 1 else stored.shape[-2]
    flat, per, even = stored.reshape(-1), stored.size // n, n // LANES * LANES
    head = flat[: even * per].reshape(n // LANES, per, LANES).transpose(0, 2, 1).reshape(even, per)
    rest = flat[even * per :]
    return np.concatenate([head, rest.reshape(n - even, per) if group == 1 else rest.reshape(per, n - even).T])


class Replay:
    """An .espdl with its .info beside it, run a step at a time; rounding is the simulated graph's, the chip's own."""

    def __init__(self, espdl: Path, rounding) -> None:
        info = espdl_shapes.parse(espdl.with_suffix(".info").read_text(encoding="utf-8"))
        self.nodes, self.constants, self.rounding = info.nodes, initializers(espdl), rounding
        self.exponents = info.exponents
        ((self.input, self.shape),) = info.inputs.items()
        self.output = self.nodes[-1][3][0]
        self.kept: dict[str, np.ndarray] = {}

    def step(self, x: np.ndarray) -> np.ndarray:
        """The integers the graph gives for x, one step's, both as the file lays them."""
        values = {self.input: x.astype(np.int64)}
        for op, attrs, ins, outs in self.nodes:
            given = [values[n] if n in values else self.constants.get(n) for n in ins]
            values[outs[0]] = self.run(op, attrs, given, ins, outs[0])
        return values[self.output]

    def scale(self, name: str) -> np.ndarray:
        return 2.0 ** np.array(self.exponents[name], dtype=np.float64)

    def rounded(self, real: np.ndarray, out: str) -> np.ndarray:
        """real, exact in float64, on out's int8 grid."""
        from esp_ppq.utils.round import ppq_tensor_round

        steps = ppq_tensor_round(torch.from_numpy(real / self.scale(out)), self.rounding).numpy()
        return np.clip(steps, -128, 127).astype(np.int64)

    def run(self, op: str, attrs: str, given: list, ins: list[str], out: str) -> np.ndarray:
        x, at = given[0], lambda key: espdl_shapes.attribute(attrs, key)
        if op == "Conv":
            real = self.convolved(given, ins, attrs)
            return self.rounded(np.maximum(real, 0) if at("activation") == "Relu" else real, out)
        if op in espdl_shapes.ELEMENTWISE:
            a, b = (v * self.scale(n) for v, n in zip(given, ins, strict=True))
            return self.rounded({"Add": np.add, "Sub": np.subtract, "Mul": np.multiply}[op](a, b), out)
        if op in TABLED:
            return self.constants[at("lut")].astype(np.int64)[x + 128]
        if op == "RequantizeLinear":
            return self.rounded(x * self.scale(ins[0]), out)
        if op in NORMS:
            return self.normed(given, ins, out, at("epsilon"))
        if op == "AveragePool":
            (run,) = at("kernel_shape")
            return self.rounded(x.reshape(x.shape[0], -1, run, x.shape[-1]).mean(2) * self.scale(ins[0]), out)
        if op == "StreamingCache":
            return self.behind(out, x, at("frame_axis"), at("window_size") - 1)
        if op == "ChunkWeights":
            return self.weighed(given, ins, out, *(at(key) for key in ("heads", "query", "window")))
        if op == "ChunkAttend":
            values = self.behind(out, given[1], 1, at("window") - given[1].shape[1])[0]
            weights = x[0, :, : at("heads") * at("window")].reshape(len(x[0]), at("heads"), -1)
            summed = np.einsum("chw,whd->chd", weights, values.reshape(len(values), at("heads"), -1))
            return self.rounded(summed.reshape(given[1].shape) * self.scale(ins[1]) / 2**WEIGHT_BITS, out)
        if op == "Concat":
            return np.concatenate(given, axis=at("axis"))
        if op == "Transpose":
            return x.transpose(at("perm"))
        if op == "Reshape":
            return x.reshape([int(d) for d in given[1]])
        if op == "Unsqueeze":
            return np.expand_dims(x, tuple(int(a) for a in given[1]))
        if op == "Slice":
            starts, ends, axes = (v.reshape(-1).tolist() for v in given[1:4])
            cut = [slice(None)] * x.ndim
            for axis, start, end in zip(axes, starts, ends, strict=True):
                cut[axis] = slice(start, end)
            return x[tuple(cut)]
        raise ValueError(f"{out}: espdl_replay has no rule for {op}")

    def behind(self, name: str, x: np.ndarray, axis: int, past: int) -> np.ndarray:
        """x after the past frames that came before it, zeros at the start, which the next step finds one step on."""
        shape = [past if i == axis else d for i, d in enumerate(x.shape)]
        whole = np.concatenate([self.kept.get(name, np.zeros(shape, np.int64)), x], axis=axis)
        self.kept[name] = np.take(whole, range(whole.shape[axis] - past, whole.shape[axis]), axis=axis)
        return whole

    def weighed(self, given: list, ins: list[str], out: str, heads: int, query: int, window: int) -> np.ndarray:
        """ai_engine's ChunkWeights: one row of a softmax a frame and head, taken in integers throughout."""
        (x,), places, table = given[0], given[1].astype(np.int64), given[2].astype(np.int64)
        each, (exponent,) = heads * query, self.exponents[ins[0]]
        q, k, p = x[:, :each], x[None, :, each : 2 * each], x[:, 2 * each :]
        keys = self.behind(out, k, 1, window - len(x))[0].reshape(window, heads, query)
        scores = np.einsum("chd,whd->chw", q.reshape(len(x), heads, query), keys)
        scores = scores + np.einsum("chm,chwm->chw", p.reshape(len(x), heads, -1), places)
        below, shift = scores.max(-1, keepdims=True) - scores, -2 * exponent - int(np.log2(STEPS_PER_NAT))
        steps = (below + (1 << (shift - 1))) >> shift if shift > 0 else below << -shift
        parts = np.where(steps < len(table), table[np.minimum(steps, len(table) - 1)], 0)
        total = parts.sum(-1, keepdims=True)
        weights = np.minimum(((parts << WEIGHT_BITS) + total // 2) // total, 2**WEIGHT_BITS - 1)
        return weights.reshape(1, len(x), heads * window)

    def convolved(self, given: list, ins: list[str], attrs: str) -> np.ndarray:
        """The exact sum of a convolution of a channels-last map, bias and all."""
        kernel, strides, dilations, pads, group = (
            espdl_shapes.attribute(attrs, key) for key in ("kernel_shape", "strides", "dilations", "pads", "group")
        )
        rank = len(kernel)
        weight = filters(given[1], group)
        weight = np.moveaxis(weight.reshape(len(weight), *kernel, -1), -1, 1).astype(np.float64)
        x = np.pad(np.moveaxis(given[0], -1, 1), [(0, 0), (0, 0), *zip(pads[:rank], pads[rank:], strict=True)])
        conv = torch.nn.functional.conv1d if rank == 1 else torch.nn.functional.conv2d
        x, weight = torch.from_numpy(x.astype(np.float64)), torch.from_numpy(np.ascontiguousarray(weight))
        summed = np.moveaxis(conv(x, weight, None, strides, 0, dilations, group).numpy(), 1, -1)
        real = summed * self.scale(ins[0]) * self.scale(ins[1])
        return real if len(given) < 3 else real + given[2] * self.scale(ins[2])

    def normed(self, given: list, ins: list[str], out: str, epsilon: float) -> np.ndarray:
        """esp-dl's RMSNormalization, or ai_engine's BiasNorm when a bias is read, in float32 as the chip takes it."""
        from esp_ppq.utils.round import ppq_tensor_round

        (s_in,), (s_out,) = self.scale(ins[0]), self.scale(out)
        (s_sum,) = self.scale(ins[2]) if len(given) > 2 else (s_in,)
        apart = given[0] * int(s_in / s_sum) - (given[2] if len(given) > 2 else 0)
        squares = torch.from_numpy((apart.astype(np.int64) ** 2).sum(-1, keepdims=True).astype(np.float32))
        steps = [torch.tensor(s, dtype=torch.float32) for s in (s_sum, s_out)]
        rms = rms_like_espdl(squares, apart.shape[-1], *steps, epsilon) * float(s_in / s_sum)
        scaled = torch.from_numpy(given[0].astype(np.float32)) * rms * torch.from_numpy(given[1].copy())
        return torch.clamp(ppq_tensor_round(scaled, self.rounding), -128, 127).numpy().astype(np.int64)


def rounding_of(graph):
    """The rounding a quantised graph simulates its chip by."""
    from esp_ppq.IR.quantize import QuantableOperation

    return next(
        op.output_quant_config[0].rounding for op in graph.operations.values() if isinstance(op, QuantableOperation)
    )


def check(espdl: Path, graph, x: np.ndarray, y: np.ndarray, step: int) -> None:
    """Refuse espdl, graph streamed step hops a time, unless it gives y, the simulation's int8 output of x, both (1,
    channels, time), integer for integer. The file's shape tells which way it lays x, so channels must differ from
    step."""
    if x.shape[1] == step:
        raise ValueError(f"{espdl}: {step} channels and {step} hops a step, its layout cannot be told")
    replay, steps = Replay(espdl, rounding_of(graph)), x.shape[2] // step
    frames = y.shape[2] // steps
    for k in range(steps):
        given = x[..., k * step : (k + 1) * step]
        got = replay.step(given if list(given.shape) == replay.shape else given.transpose(0, 2, 1))
        want = y[..., k * frames : (k + 1) * frames]
        got = got if got.shape == want.shape else got.transpose(0, 2, 1)
        if off := int(np.count_nonzero(got != want)):
            raise ValueError(f"{espdl}: run as the chip runs it, step {k} differs in {off} of {want.size} values")
