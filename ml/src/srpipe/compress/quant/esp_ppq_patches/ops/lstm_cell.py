"""LstmCell (espdl_lstm_cell.cpp): an LSTM cell's gate products, gates and state with the probability head after it,
as Silero VAD's network runs them (KEHOACH 3.10), as one op."""

from __future__ import annotations

import contextlib
import math
from collections.abc import Iterator
from dataclasses import dataclass

import numpy as np

from ..base import exponent_of, laid_shape, linked

LSTM_CELL = "LstmCell"
GATE_TABLES = ("Sigmoid", "Sigmoid", "Tanh", "Sigmoid")  # i, f, g, o in torch's order
LANES = 8
SHIFTS = ("shift_ih", "shift_hh", "shift_fc", "shift_ig", "shift_h", "shift_out")


@dataclass
class Cell:
    """The ops of one cell and head, the variables the op reads and writes, and the tables' LUT ops."""

    ops: list
    x: object
    h: object
    c: object
    params: list
    tables: list
    outputs: list
    shifts: dict
    lut_step: int
    configs: list
    out_configs: list


def single_reader(graph, var):
    """The one op reading var, None when it is a graph output or more ops read it."""
    return var.dest_ops[0] if var.name not in graph.outputs and len(var.dest_ops) == 1 else None


def lut_kind(op) -> str | None:
    return op.attributes.get("original_op_type") if op is not None and op.type == "LUT" else None


def other_input(op, var):
    return next((v for v in op.inputs if v is not var), None)


def flat_source(graph, var, info) -> tuple[object, list]:
    """(the variable whose values var holds in the same order, the Transpose and Reshape between them): a Reshape
    of a Transpose of a map whose axes but the last are one passes its channels on unmoved."""
    reshape = var.source_op
    if reshape is None or reshape.type != "Reshape" or single_reader(graph, reshape.inputs[0]) is not reshape:
        return var, []
    transpose = reshape.inputs[0].source_op
    if transpose is None or transpose.type != "Transpose":
        return var, []
    source = transpose.inputs[0]
    if single_reader(graph, source) is not transpose or math.prod(laid_shape(source, info)[:-1]) != 1:
        return var, []
    return source, [transpose, reshape]


def found_cell(graph, split, info) -> Cell | None:
    """The cell around split, a Split of an Add of two Gemms into four gates, when its ops are those Silero VAD's
    network exports at int16 with its gate Gemms at W8A16; None otherwise."""
    from esp_ppq.parser.espdl.espdl_typedef import EspQuantType

    if split.type != "Split" or len(split.outputs) != len(GATE_TABLES):
        return None
    add = split.inputs[0].source_op
    if add is None or add.type != "Add" or single_reader(graph, split.inputs[0]) is not split:
        return None
    gemms = [v.source_op for v in add.inputs]
    if len(gemms) != 2 or any(
        g is None or g.type != "Gemm" or single_reader(graph, g.outputs[0]) is not add for g in gemms
    ):
        return None
    luts = [single_reader(graph, v) for v in split.outputs]
    if tuple(lut_kind(op) for op in luts) != GATE_TABLES:
        return None
    sig_i, sig_f, tanh_g, sig_o = (op.outputs[0] for op in luts)
    mul_fc, mul_ig = single_reader(graph, sig_f), single_reader(graph, sig_i)
    if mul_fc is None or mul_fc.type != "Mul" or mul_ig is None or mul_ig.type != "Mul":
        return None
    c = other_input(mul_fc, sig_f)
    if c is None or c.name not in graph.inputs or single_reader(graph, tanh_g) is not mul_ig:
        return None
    add_c = single_reader(graph, mul_fc.outputs[0])
    if add_c is None or add_c.type != "Add" or single_reader(graph, mul_ig.outputs[0]) is not add_c:
        return None
    c_next = add_c.outputs[0]
    if c_next.name not in graph.outputs or len(c_next.dest_ops) != 1 or lut_kind(c_next.dest_ops[0]) != "Tanh":
        return None
    tanh_c = c_next.dest_ops[0]
    mul_h = single_reader(graph, tanh_c.outputs[0])
    if mul_h is None or mul_h.type != "Mul" or single_reader(graph, sig_o) is not mul_h:
        return None
    h_next = mul_h.outputs[0]
    if h_next.name not in graph.outputs or len(h_next.dest_ops) != 1 or h_next.dest_ops[0].type != "Relu":
        return None
    relu = h_next.dest_ops[0]
    head = single_reader(graph, relu.outputs[0])
    if head is None or head.type != "Gemm":
        return None
    sig_p = single_reader(graph, head.outputs[0])
    if lut_kind(sig_p) != "Sigmoid" or sig_p.outputs[0].name not in graph.outputs:
        return None
    hh = next((g for g in gemms if g.inputs[0].name in graph.inputs), None)
    ih = next((g for g in gemms if g is not hh), None)
    if hh is None or ih is None:
        return None
    x, folded = flat_source(graph, ih.inputs[0], info)
    h = hh.inputs[0]
    hidden = laid_shape(h, info)[-1]
    narrow, wide = EspQuantType.W8A16, EspQuantType.S16
    others = [add, split, *luts, mul_fc, mul_ig, add_c, tanh_c, mul_h, relu, head, sig_p, *folded]
    if hidden % LANES or any(g.attributes.get("quant_type") != narrow for g in (ih, hh)):
        return None
    if any(op.attributes.get("quant_type") != wide for op in others):
        return None
    if any(
        len(g.inputs) != 3 or g.inputs[1].value is None or g.inputs[1].value.numel() != 4 * hidden * hidden
        for g in (ih, hh)
    ):
        return None
    if len(head.inputs) != 3 or head.inputs[1].value.numel() != hidden or laid_shape(x, info)[-1] != hidden:
        return None
    e = {
        name: exponent_of(v, info)
        for name, v in (
            ("x", x),
            ("h", h),
            ("c", c),
            ("w_ih", ih.inputs[1]),
            ("w_hh", hh.inputs[1]),
            ("gates", add.outputs[0]),
            ("ih", ih.outputs[0]),
            ("hh", hh.outputs[0]),
            ("i", sig_i),
            ("f", sig_f),
            ("g", tanh_g),
            ("o", sig_o),
            ("fc", mul_fc.outputs[0]),
            ("ig", mul_ig.outputs[0]),
            ("c_next", c_next),
            ("tc", tanh_c.outputs[0]),
            ("h_next", h_next),
            ("relu", relu.outputs[0]),
            ("w_out", head.inputs[1]),
            ("z", head.outputs[0]),
        )
    }
    if None in e.values() or not (e["ih"] == e["hh"] == e["gates"] and e["fc"] == e["ig"] == e["c_next"]):
        return None
    if e["relu"] != e["h_next"]:
        return None
    shifts = {
        "shift_ih": e["gates"] - e["x"] - e["w_ih"],
        "shift_hh": e["gates"] - e["h"] - e["w_hh"],
        "shift_fc": e["fc"] - e["f"] - e["c"],
        "shift_ig": e["ig"] - e["i"] - e["g"],
        "shift_h": e["h_next"] - e["o"] - e["tc"],
        "shift_out": e["z"] - e["relu"] - e["w_out"],
    }
    if shifts["shift_ih"] < 1 or shifts["shift_hh"] < 1 or min(shifts.values()) < 0:
        return None
    table_ops = [luts[0], luts[2], tanh_c, sig_p]
    steps = {op.attributes.get("int16_lut_step") for op in [*luts, tanh_c, sig_p]}
    if len(steps) != 1 or None in steps or (step := int(steps.pop())) & (step - 1):
        return None
    if any(info.get_lut(op.attributes.get("lut")) is None for op in [*luts, tanh_c, sig_p]):
        return None
    if len({op.attributes["lut"] for op in (luts[0], luts[1], luts[3])}) != 1:
        return None
    params = [ih.inputs[1], ih.inputs[2], hh.inputs[1], hh.inputs[2], head.inputs[1], head.inputs[2]]
    x_config = (folded[0] if folded else ih).input_quant_config[0]
    configs = [x_config, hh.input_quant_config[0], mul_fc.input_quant_config[mul_fc.inputs.index(c)]]
    configs += [ih.input_quant_config[1], ih.input_quant_config[2], hh.input_quant_config[1], hh.input_quant_config[2]]
    configs += [head.input_quant_config[1], head.input_quant_config[2]]
    configs += [op.output_quant_config[0] for op in table_ops]
    outputs = [sig_p.outputs[0], h_next, c_next]
    out_configs = [sig_p.output_quant_config[0], mul_h.output_quant_config[0], add_c.output_quant_config[0]]
    return Cell([ih, hh, *others], x, h, c, params, table_ops, outputs, shifts, step, configs, out_configs)


def lstm_cell_from(graph, split, info) -> bool:
    """The cell around split as one LstmCell when found_cell finds it: inputs x, h, c, the gate weights and biases of
    x and of h, the head's weights and bias, and the tables of the gates' sigmoid and tanh, of c_next's tanh and of the
    head's sigmoid as parameters on their exponents; outputs p, h_next and c_next."""
    from esp_ppq.core import DataType, OperationQuantizationConfig
    from esp_ppq.IR.quantize import QuantableOperation

    cell = found_cell(graph, split, info)
    if cell is None:
        return False
    keep = {id(v) for v in [cell.x, cell.h, cell.c, *cell.params, *cell.outputs]}
    platform, quant_type = cell.ops[-1].platform, cell.ops[2].attributes["quant_type"]
    tables = []
    for op in cell.tables:
        table = graph.create_variable(value=info.get_lut(op.attributes["lut"]).clone(), is_parameter=True)
        table.dtype = DataType.INT16
        info.add_var_exponents(table.name, info.get_var_exponents(op.outputs[0].name))
        tables.append(table)
    dropped = []
    for op in cell.ops:
        # remove_operation drops an op's parameters with it, the kept weights among them: unlink every input first.
        dropped += [v for v in op.outputs if id(v) not in keep]
        dropped += [v for v in op.inputs if v.is_parameter and id(v) not in keep]
        for var in op.inputs:
            if op in var.dest_ops:
                var.dest_ops.remove(op)
        for var in op.outputs:
            var.source_op = None
        op.inputs.clear()
        op.outputs.clear()
        graph.remove_operation(op)
    for var in dropped:
        if var.name in graph.variables:
            graph.remove_variable(var)
    attributes = {"quant_type": quant_type, "hidden": int(laid_shape(cell.h, info)[-1])}
    attributes |= {name: int(cell.shifts[name]) for name in SHIFTS} | {"lut_shift": int(math.log2(cell.lut_step))}
    op = graph.create_operation(op_type=LSTM_CELL, attributes=attributes)
    config = OperationQuantizationConfig(cell.configs, cell.out_configs)
    linked(
        graph, QuantableOperation(op, config, platform), [cell.x, cell.h, cell.c, *cell.params, *tables], cell.outputs
    )
    return True


@contextlib.contextmanager
def lstm_cell() -> Iterator[None]:
    """Each LSTM cell and probability head Silero VAD's network exports (KEHOACH 3.10) as one LstmCell (KEHOACH 3.14
    step 2.5): esp-dl ran its two W8A16 gate Gemms at the PSRAM's pace without loading ahead, and seventeen small ops
    after them each through its own call. The op computes both products with gemv_w8a16, loading the next weights into
    the dcache meanwhile, and the rest in scalar C, every integer as those ops give it. Silero VAD on board C: those
    ops took 2.2 ms of a 4.6 ms chunk.
    """
    from esp_ppq.parser.espdl.espdl_typedef import ExporterPatternInfo
    from esp_ppq.parser.espdl_exporter import EspdlExporter

    prepare = EspdlExporter.prepare_graph

    def joining(self, graph, *args, **kwargs):
        graph = prepare(self, graph, *args, **kwargs)
        info = ExporterPatternInfo()
        for op in list(graph.operations.values()):
            if op.name in graph.operations:
                lstm_cell_from(graph, op, info)
        return graph

    EspdlExporter.prepare_graph = joining
    try:
        yield
    finally:
        EspdlExporter.prepare_graph = prepare


def rounded(acc: np.ndarray, shift: int, even: bool) -> np.ndarray:
    """int64 values >> shift rounded half up (S3) or half to even (S31)."""
    acc = np.asarray(acc, dtype=np.int64)
    if not shift:
        return acc
    floor, rest, half = acc >> shift, acc & ((1 << shift) - 1), 1 << (shift - 1)
    return floor + ((rest > half) | ((rest == half) & (((floor & 1) == 1) if even else True)))


def round16(acc: np.ndarray, shift: int, even: bool) -> np.ndarray:
    """int64 sums >> shift rounded as the chip rounds, then saturated to int16."""
    return np.clip(rounded(acc, shift, even), -32768, 32767)


def looked_up(table: np.ndarray, v: np.ndarray, shift: int, even: bool) -> np.ndarray:
    """esp-dl's int16 table of step 2^shift at int16 values v: the nearest entry, half up (S3) or to even (S31)."""
    index = rounded(np.asarray(v, dtype=np.int64) + 32768, shift, even)
    return table[np.clip(index, 0, len(table) - 1)].astype(np.int64)


def lstm_cell_reference(x, h, c, params, tables, shifts: dict, lut_shift: int, even: bool = False):
    """(p, h_next, c_next) of an LstmCell from its int16 x, h, c, its parameters (gate weights [4H / 8][H][8] and
    biases of x and of h, head weights and bias) and its four tables, as espdl_lstm_cell.cpp computes them."""
    w_ih, b_ih, w_hh, b_hh, w_out, b_out = (np.asarray(p, dtype=np.int64) for p in params)
    hidden = len(h)
    dense = [w.reshape(-1, hidden, LANES).transpose(0, 2, 1).reshape(-1, hidden) for w in (w_ih, w_hh)]
    ih = round16(dense[0] @ x + b_ih, shifts["shift_ih"], even)
    hh = round16(dense[1] @ h + b_hh, shifts["shift_hh"], even)
    gates = np.clip(ih + hh, -32768, 32767)
    sig, tanh, tanh_c, sig_p = (np.asarray(t, dtype=np.int64) for t in tables)
    i, f, g, o = (gates[k * hidden : (k + 1) * hidden] for k in range(4))
    i, f, o = (looked_up(sig, v, lut_shift, even) for v in (i, f, o))
    g = looked_up(tanh, g, lut_shift, even)
    c_next = np.clip(round16(f * c, shifts["shift_fc"], even) + round16(i * g, shifts["shift_ig"], even), -32768, 32767)
    h_next = round16(o * looked_up(tanh_c, c_next, lut_shift, even), shifts["shift_h"], even)
    z = round16(np.dot(w_out.reshape(-1), np.maximum(h_next, 0)) + b_out.reshape(-1)[0], shifts["shift_out"], even)
    p = looked_up(sig_p, np.array([z]), lut_shift, even)
    return p, h_next, c_next
