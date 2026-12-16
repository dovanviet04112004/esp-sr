"""BiasNorm (espdl_bias_norm.cpp): Zipformer's norm, quantised as an RMSNormalization that also reads a bias."""

from __future__ import annotations

import contextlib
import functools
from collections.abc import Callable, Iterator

from ..base import exponent_of, int8_tensor
from ..quantise import made_by, scalar_and_other
from ..simulate import rms_like_espdl

BIAS_NORM, RMS_NORM = "BiasNorm", "RMSNormalization"
FINEST_SHIFT = 7
SUM_LIMIT, BIAS_LIMIT = 2**32, 2**15  # squares summed in uint32, the bias in int16


def bias_on_grid(bias, s_in: float):
    """bias in whole steps of s_in / 2^shift, and shift: the finest up to FINEST_SHIFT at which no frame of int8
    values sums its squares to SUM_LIMIT; refused when not even s_in itself is coarse enough."""
    import torch

    for shift in range(FINEST_SHIFT, -1, -1):
        steps = torch.round(bias.double() * 2**shift / s_in)
        farthest = torch.maximum(steps + 128 * 2**shift, 127 * 2**shift - steps)
        if float((farthest**2).sum()) < SUM_LIMIT and float(steps.abs().max()) < BIAS_LIMIT:
            return steps, shift
    raise ValueError(f"a bias up to {float(bias.abs().max()):.3g} on an input of step {s_in:.3g} overflows BiasNorm")


def over_last_axis(mean) -> bool:
    """mean, a ReduceMean, takes axis -1 alone, given as an attribute or an input: the graph has no shapes yet."""
    axes = mean.attributes.get("axes")
    if axes is None and len(mean.inputs) > 1 and mean.inputs[1].value is not None:
        axes = mean.inputs[1].value.reshape(-1).tolist()
    return axes is not None and list(axes) == [-1]


def bias_norm_chain(power):
    """The input, bias, scale, epsilon, output and ops of x / sqrt(mean((x - bias)^2) + epsilon) * scale, the mean over
    the last axis, around the Pow power, or None when power is in no such chain."""
    squared = scalar_and_other(power)
    centring = made_by(squared[1], "Sub") if squared is not None and squared[0] == 2.0 else None
    if centring is None or not centring.inputs[1].is_parameter:
        return None
    ops, var = [centring, power], power.outputs[0]
    for kind in ("ReduceMean", "Add", "Sqrt", "Div", "Mul"):
        if len(var.dest_ops) != 1 or var.dest_ops[0].type != kind:
            return None
        ops.append(var.dest_ops[0])
        var = ops[-1].outputs[0]
    _, _, mean, adding, _, dividing, scaling = ops
    (x, bias), epsilon = centring.inputs, scalar_and_other(adding)
    scale = next((v for v in scaling.inputs if v.is_parameter), None)
    if dividing.inputs[0] is not x or epsilon is None or scale is None or not over_last_axis(mean):
        return None
    return x, bias, scale, epsilon[0], var, ops


def fuse_bias_norms(graph):
    """graph with each bias_norm_chain as one RMSNormalization whose third input is the bias."""
    for power in [op for op in graph.operations.values() if op.type == "Pow"]:
        chain = bias_norm_chain(power)
        if chain is None:
            continue
        x, bias, scale, epsilon, out, ops = chain
        # An operation leaves the graph with its parameters, so these two leave their readers first.
        for var in (bias, scale):
            for reader in var.dest_ops:
                reader.inputs.remove(var)
            var.dest_ops.clear()
        inner = [v for op in ops for v in op.outputs if v is not out]
        for op in ops:
            graph.remove_operation(op)
        for var in inner:
            graph.remove_variable(var)
        attributes = {"axis": -1, "epsilon": epsilon, "stash_type": 1}
        graph.create_operation(op_type=RMS_NORM, attributes=attributes, inputs=[x, scale, bias], outputs=[out])
    return graph


def bias_norm_like_espdl(op, values: list, ctx=None, *, simulate: Callable, platforms: frozenset, **kwargs):
    """op's output as BiasNorm computes it on the chip once op, on one of platforms, has its input and output quantised,
    its float output before that; simulate's for an RMSNormalization that reads no bias. The gradient is the float's."""
    import torch
    from esp_ppq.core import QuantizationStates
    from esp_ppq.IR.quantize import QuantableOperation
    from esp_ppq.utils.round import ppq_tensor_round

    if len(values) < 3:
        return simulate(op, values, ctx, **kwargs)
    x, epsilon = values[0], op.attributes["epsilon"]
    scale, bias = values[1].to(x.device), values[2].to(x.device)
    floating = x / torch.sqrt((x - bias).pow(2).mean(dim=-1, keepdim=True) + epsilon) * scale
    if not isinstance(op, QuantableOperation) or op.platform not in platforms:
        return floating
    given, out = op.input_quant_config[0], op.output_quant_config[0]
    if not all(QuantizationStates.is_activated(c.dominated_by.state) for c in (given, out)):
        return floating
    with torch.no_grad():
        s_in, s_out = given.scale.to(x.device), out.scale.to(x.device)
        q, (steps, shift) = x / s_in, bias_on_grid(bias, float(s_in))
        squares = ((q.double() * 2**shift - steps) ** 2).sum(-1, keepdim=True).float()
        # The mean square is on the bias's grid, the output on the input's: the two differ by 2^shift exactly.
        rms = rms_like_espdl(squares, x.shape[-1], s_in / 2**shift, s_out, epsilon) * 2**shift
        y = torch.clamp(ppq_tensor_round(q * rms * scale, out.rounding), out.quant_min, out.quant_max) * s_out
    return floating - floating.detach() + y


def bias_norm_from(op, info) -> bool:
    """op, an RMSNormalization that reads a bias, as the chip's BiasNorm, the bias as int16 on its bias_on_grid;
    refused at 16 bits, where neither esp-dl nor ai_engine has the op."""
    import torch
    from esp_ppq.core import DataType

    if op.type != RMS_NORM or len(op.inputs) < 3:
        return False
    exponent = exponent_of(op.inputs[0], info)
    if exponent is None or not all(int8_tensor(c) for c in (op.input_quant_config[0], op.output_quant_config[0])):
        raise ValueError(f"{op.name}: BiasNorm runs int8 to int8 alone")
    bias = op.inputs[2]
    steps, shift = bias_on_grid(bias.value, 2.0**exponent)
    bias.value, bias.dtype = steps.to(torch.int16), DataType.INT16
    info.add_var_exponents(bias.name, [exponent - shift])
    op.type = BIAS_NORM
    return True


@contextlib.contextmanager
def bias_norm() -> Iterator[None]:
    """Zipformer's BiasNorm, x over the root mean square of x less a bias a channel, times a scale, reaches ESP-PPQ as
    seven ops each rounded on its own, and esp-dl has none for it; this loads each as one RMSNormalization that also
    reads the bias, kept float as its scale is, simulates it as ai_engine's op computes it and exports it as that op
    (KEHOACH 3.12): the squares of x less the bias exactly, in whole steps of a grid finer than x's, then esp-dl's
    RMSNormalization."""
    from esp_ppq.api import interface
    from esp_ppq.api.espdl_interface import get_target_platform
    from esp_ppq.core import QuantizationStates
    from esp_ppq.executor.base import OPERATION_FORWARD_TABLE
    from esp_ppq.parser.espdl.espdl_typedef import ExporterPatternInfo
    from esp_ppq.parser.espdl_exporter import EspdlExporter
    from esp_ppq.quantization.quantizer.EspdlQuantizer import BaseEspdlQuantizer

    from srpipe.compress.quant.ptq_espdl import BITS, target

    format_graph, configure = interface.format_graph, BaseEspdlQuantizer.create_espdl_quant_config
    prepare = EspdlExporter.prepare_graph

    def configured(self, operation, *args, **kwargs):
        config = configure(self, operation, *args, **kwargs)
        if operation.type == RMS_NORM and operation.num_of_input > 2:
            config.input_quantization_config[2].state = QuantizationStates.FP32
        return config

    def renaming(self, graph, *args, **kwargs):
        graph, info = prepare(self, graph, *args, **kwargs), ExporterPatternInfo()
        for op in graph.operations.values():
            bias_norm_from(op, info)
        return graph

    platforms = frozenset({get_target_platform(target(), BITS)})
    tables = list({id(t): t for t in OPERATION_FORWARD_TABLE.values()}.values())
    simulated = [table[RMS_NORM] for table in tables]
    interface.format_graph = lambda graph: fuse_bias_norms(format_graph(graph))
    BaseEspdlQuantizer.create_espdl_quant_config, EspdlExporter.prepare_graph = configured, renaming
    for table, simulate in zip(tables, simulated, strict=True):
        table[RMS_NORM] = functools.partial(bias_norm_like_espdl, simulate=simulate, platforms=platforms)
    try:
        yield
    finally:
        interface.format_graph = format_graph
        BaseEspdlQuantizer.create_espdl_quant_config, EspdlExporter.prepare_graph = configure, prepare
        for table, simulate in zip(tables, simulated, strict=True):
            table[RMS_NORM] = simulate
