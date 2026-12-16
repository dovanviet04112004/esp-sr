"""ChunkWeights and ChunkAttend (espdl_chunk_attention.cpp): a ctc layer's attention weights over its chunk and the
chunks of context before it, and the sums of a map by them, in integers alone (KEHOACH 3.14)."""

from __future__ import annotations

import contextlib
import functools
import math
from collections.abc import Iterator

from ..base import exponent_of

CHUNK_WEIGHTS, CHUNK_ATTEND = "ChunkWeights", "ChunkAttend"
WEIGHT_BITS = 15  # a weight of one is 2^WEIGHT_BITS, held in int16
STEPS_PER_NAT, TABLE_SIZE = 32, 384  # exp(-k / STEPS_PER_NAT), zero past its end
SCORES, PLACES, SUMS = "bhdnc,bhdnw->bhncw", "bhmnc,hmcw->bhncw", "bhncw,bhdnw->bhdnc"


def exp_steps():
    """exp(-k / STEPS_PER_NAT) of every k of the table, as int16."""
    import torch

    k = torch.arange(TABLE_SIZE, dtype=torch.float64)
    return torch.round((2**WEIGHT_BITS - 1) * torch.exp(-k / STEPS_PER_NAT)).to(torch.int64)


def seen(x, frames: int, window: int):
    """A map (batch, channels, time) as the frames each chunk of it sees, (batch, channels, chunks, window)."""
    import torch

    padded = torch.nn.functional.pad(x, (window - frames, 0))
    return padded.unfold(2, window, frames)


def halved(value, shift: int):
    """value / 2^shift in integers, half up; value * 2^-shift when shift is negative."""
    return (value + (1 << (shift - 1))) >> shift if shift > 0 else value << -shift


def integer_weights(scores, exponent: int):
    """The softmax over the last axis of integer scores on the grid 2^exponent, as integers of 2^-WEIGHT_BITS: each
    score's distance below its row's best, in whole steps of the table, then its share of the row."""
    import torch

    below = halved(scores.amax(-1, keepdim=True) - scores, -exponent - round(math.log2(STEPS_PER_NAT)))
    table = torch.cat([exp_steps(), torch.zeros(1, dtype=torch.int64)]).to(scores.device)
    parts = table[below.clamp(max=TABLE_SIZE)]
    total = parts.sum(-1, keepdim=True)
    return ((parts << WEIGHT_BITS) + total // 2).div(total, rounding_mode="floor").clamp(max=2**WEIGHT_BITS - 1)


def place_steps(table, scale: float):
    """The place table in whole steps of the input's grid, as int16."""
    return (table.double() / scale).round().clamp(-(2**15), 2**15 - 1)


def active(config) -> bool:
    from esp_ppq.core import QuantizationStates

    return QuantizationStates.is_activated(config.dominated_by.state)


def weights_forward(op, values: list, ctx=None, **kwargs):
    """Each frame's weights over the window it sees, (batch, heads x window, time): float until the input is quantised,
    then as the chip's integers give them. The gradient is the float's."""
    import torch
    from esp_ppq.IR.quantize import QuantableOperation

    x, table = values[0], values[1].to(values[0].device)
    heads, query, place = (op.attributes[k] for k in ("heads", "query", "place"))
    frames, window = op.attributes["chunk_frames"], op.attributes["window"]
    batch, time = x.shape[0], x.shape[2]

    def scores(x, table):
        q, k, p = x.split([heads * query, heads * query, heads * place], dim=1)
        q, p = (v.reshape(batch, heads, -1, time // frames, frames) for v in (q, p))
        k = seen(k, frames, window).reshape(batch, heads, query, -1, window)
        return torch.einsum(SCORES, q, k) + torch.einsum(PLACES, p, table)

    def laid(weights):
        return weights.permute(0, 1, 4, 2, 3).reshape(batch, heads * window, time)

    floating = laid(scores(x, table).softmax(-1))
    if not isinstance(op, QuantableOperation) or not active(op.input_quant_config[0]):
        return floating
    with torch.no_grad():
        scale = float(op.input_quant_config[0].scale)
        exact = scores((x.double() / scale).round(), place_steps(table, scale)).to(torch.int64)
        held = laid(integer_weights(exact, 2 * round(math.log2(scale)))).to(x.dtype) * 2.0**-WEIGHT_BITS
    return floating - floating.detach() + held


def attend_forward(op, values: list, ctx=None, **kwargs):
    """The sum of the frames of a map each frame sees by the weights of the op's heads, each head its share of the
    channels: float until input and output are quantised, then exact and rounded once, as the chip rounds."""
    import torch
    from esp_ppq.IR.quantize import QuantableOperation
    from esp_ppq.utils.round import ppq_tensor_round

    weights, x = values[0].to(values[1].device), values[1]
    heads, frames, window = (op.attributes[k] for k in ("heads", "chunk_frames", "window"))
    batch, each, time = x.shape[0], x.shape[1] // heads, x.shape[2]

    def summed(weights, x):
        w = weights[:, : heads * window].reshape(batch, heads, window, time // frames, frames).permute(0, 1, 3, 4, 2)
        return torch.einsum(SUMS, w, seen(x, frames, window).reshape(batch, heads, each, -1, window)).reshape(x.shape)

    floating = summed(weights, x)
    if not isinstance(op, QuantableOperation):
        return floating
    given, out = op.input_quant_config[1], op.output_quant_config[0]
    if not (active(given) and active(out)):
        return floating
    with torch.no_grad():
        steps = summed(weights.double(), x.double()) / out.scale.double().to(x.device)
        held = torch.clamp(ppq_tensor_round(steps, out.rounding), out.quant_min, out.quant_max) * out.scale.to(x.device)
    return floating - floating.detach() + held.to(x.dtype)


def between(end, start) -> list:
    """Every op on the way back from the variable end to the variable start."""
    found, queue = [], [end]
    while queue:
        var = queue.pop()
        op = None if var is start else var.source_op
        if op is not None and op not in found:
            found.append(op)
            queue.extend(v for v in op.inputs if not v.is_parameter)
    return found


def behind(var, kind: str):
    """The op of kind nearest behind var, along first inputs."""
    op = var.source_op
    while op is not None and op.type != kind:
        op = op.inputs[0].source_op
    return op


def equation_of(op) -> str | None:
    found = op.attributes.get("equation") if op is not None and op.type == "Einsum" else None
    return found.decode() if isinstance(found, bytes) else found


def swap_out(graph, ops: list, keep: list) -> None:
    """Take ops out of graph with every variable between them; the variables of keep stay, without those ops."""
    kept_params = [v for v in keep if v.is_parameter]
    for var in kept_params:
        for reader in list(var.dest_ops):
            if reader in ops:
                reader.inputs.remove(var)
                var.dest_ops.remove(reader)
    inner = [v for op in ops for v in op.outputs if v not in keep]
    for op in ops:
        graph.remove_operation(op)
    for var in inner:
        graph.remove_variable(var)


def fuse_chunk_attention(graph):
    """graph with each ctc SharedAttention's softmax as one ChunkWeights and each sum by it as one ChunkAttend."""
    for softmax in [op for op in graph.operations.values() if op.type == "Softmax"]:
        added = softmax.inputs[0].source_op
        products = [v.source_op for v in added.inputs] if added is not None and added.type == "Add" else []
        if [equation_of(op) for op in products] != [SCORES, PLACES]:
            continue
        table = next(v for v in products[1].inputs if v.is_parameter)
        split = behind(products[0].inputs[0], "Split")
        x, out = split.inputs[0], softmax.outputs[0]
        heads, place, frames, window = table.value.shape
        query = products[0].inputs[0].source_op.inputs[1].value.reshape(-1)[2]
        sums = [
            op
            for op in graph.operations.values()
            if equation_of(op) == SUMS and behind(op.inputs[0], "Softmax") is softmax
        ]
        sizes = {"chunk_frames": int(frames), "window": int(window)}
        made = graph.create_variable()
        for total in sums:
            joined = total.outputs[0].dest_ops[0]
            values, result = behind(total.inputs[1], "Pad").inputs[0], joined.outputs[0]
            used = int(total.inputs[1].source_op.inputs[1].value.reshape(-1)[1])
            swap_out(graph, [joined, total, *between(total.inputs[1], values)], [values, result])
            graph.create_operation(
                CHUNK_ATTEND, attributes=sizes | {"heads": used}, inputs=[made, values], outputs=[result]
            )
        for slicer in list(out.dest_ops):
            swap_out(graph, [slicer], [out])
        swap_out(graph, [softmax, *between(softmax.inputs[0], x)], [x, table])
        graph.create_operation(
            CHUNK_WEIGHTS,
            attributes=sizes | {"heads": int(heads), "query": int(query), "place": int(place)},
            inputs=[x, table],
            outputs=[made],
        )
    return graph


def as_exported(op, graph, info) -> None:
    """op's constants and weights as the chip's op reads them: the place table in int16 steps of the input's grid,
    (frames, heads, window, place), the exponential's table beside it, and the weights int16."""
    import torch
    from esp_ppq.core import DataType

    if op.type != CHUNK_WEIGHTS:
        return
    exponent = exponent_of(op.inputs[0], info)
    places, weights = op.inputs[1], op.outputs[0]
    places.value = place_steps(places.value, 2.0**exponent).to(torch.int16).permute(2, 0, 3, 1).contiguous()
    places.dtype, weights.dtype = DataType.INT16, DataType.INT16
    info.add_var_exponents(places.name, [exponent])
    info.add_var_exponents(weights.name, [-WEIGHT_BITS])
    steps = graph.create_variable(value=exp_steps().to(torch.int16), is_parameter=True)
    steps.dtype = DataType.INT16
    info.add_var_exponents(steps.name, [-WEIGHT_BITS])
    op.inputs.append(steps)
    steps.dest_ops.append(op)
    op.config.input_quantization_config.append(op.input_quant_config[1].copy())


@contextlib.contextmanager
def chunk_attention() -> Iterator[None]:
    """Zipformer's attention over a chunk and the chunks before it (KEHOACH 3.12) reaches ESP-PPQ as a score of forty
    ops, slices and joins among them, and a softmax in float; this loads it as ChunkWeights and ChunkAttend, quantises
    their maps, leaves the weights on the grid the ops give them, and exports both as ai_engine's, which keep the keys
    and values of the chunks before in caches of their own."""
    from esp_ppq.api import interface
    from esp_ppq.core import QuantizationStates
    from esp_ppq.executor.base import OPERATION_FORWARD_TABLE
    from esp_ppq.parser.espdl.espdl_typedef import CONV_LAYOUT_OP_SET, ExporterPatternInfo
    from esp_ppq.parser.espdl_exporter import EspdlExporter
    from esp_ppq.quantization.quantizer.EspdlQuantizer import BaseEspdlQuantizer

    kinds = {CHUNK_WEIGHTS: weights_forward, CHUNK_ATTEND: attend_forward}
    format_graph, configure = interface.format_graph, BaseEspdlQuantizer.create_espdl_quant_config
    prepare, quantised = EspdlExporter.prepare_graph, BaseEspdlQuantizer.quant_operation_types

    def configured(self, operation, *args, **kwargs):
        config = configure(self, operation, *args, **kwargs)
        if operation.type == CHUNK_WEIGHTS:
            config.input_quantization_config[1].state = QuantizationStates.FP32
            config.output_quantization_config[0].state = QuantizationStates.FP32
        elif operation.type == CHUNK_ATTEND:
            config.input_quantization_config[0].state = QuantizationStates.FP32
        return config

    def prepared(self, graph, *args, **kwargs):
        graph, info = prepare(self, graph, *args, **kwargs), ExporterPatternInfo()
        for op in list(graph.operations.values()):
            as_exported(op, graph, info)
        return graph

    tables = list({id(t): t for t in OPERATION_FORWARD_TABLE.values()}.values())
    interface.format_graph = lambda graph: fuse_chunk_attention(format_graph(graph))
    BaseEspdlQuantizer.create_espdl_quant_config, EspdlExporter.prepare_graph = configured, prepared
    BaseEspdlQuantizer.quant_operation_types = property(lambda self: quantised.fget(self) | set(kinds))
    CONV_LAYOUT_OP_SET.update(kinds)
    for table in tables:
        table.update({kind: functools.partial(forward) for kind, forward in kinds.items()})
    try:
        yield
    finally:
        interface.format_graph = format_graph
        BaseEspdlQuantizer.create_espdl_quant_config, EspdlExporter.prepare_graph = configure, prepare
        BaseEspdlQuantizer.quant_operation_types = quantised
        CONV_LAYOUT_OP_SET.difference_update(kinds)
        for table in tables:
            for kind in kinds:
                del table[kind]
