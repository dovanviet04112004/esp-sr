"""esp-dl's shapes replayed over an exported .info: a weight left channels-first over channels-last data, a Reshape of
another size, a grouped convolution that multiplies channels and a convolution whose pads change the size are refused,
each beside the same graph done right; an op the replay does not know leaves its output unchecked."""

from __future__ import annotations

from srpipe.compress.quant import espdl_shapes


def info(nodes: list[str], declared: list[str] = (), values: dict[str, str] | None = None, x: str = "1x148x24") -> str:
    """An .info as ESP-PPQ's exporter prints it, its one input x."""
    tails = [
        f"%{name}, shape: [{len(v.split(','))}], exponents: [0], \nvalue: array([{v}])"
        for name, v in (values or {}).items()
    ]
    return "\n".join(
        ["graph main_graph (", f"  %x[INT8, {x}], exponents: [-4]", ") initializers ("]
        + [f"  {d}" for d in declared]
        + [") {"]
        + [f"  {n}" for n in nodes]
        + ["}"]
        + tails
    )


def problems(text: str) -> list[str]:
    return espdl_shapes.problems(espdl_shapes.parse(text))


def test_a_weight_left_channels_first_is_refused_and_one_vector_passes() -> None:
    nodes = ["%y = Mul[quant_type = 'S8'](%w, %x)"]
    assert problems(info(nodes, ["%w[INT8, 24x1]"])) == ["y: Mul broadcasts [24, 1] with [1, 148, 24]"]
    assert problems(info(nodes, ["%w[INT8, 24]"])) == []


def test_a_reshape_of_another_size_is_refused() -> None:
    nodes = ["%y = Reshape[allowzero = 0, quant_type = 'S8'](%x, %s)"]
    assert problems(info(nodes, ["%s[INT64, 4]"], {"s": "1, 37, 4, 12"})) == [
        "y: Reshape of [1, 148, 24] to [1, 37, 4, 12]"
    ]
    assert problems(info(nodes, ["%s[INT64, 4]"], {"s": "1, -1, 4, 6"})) == []


def test_a_grouped_convolution_that_multiplies_channels_breaks_the_shapes_after_it() -> None:
    def graph(group: int, weight: str) -> str:
        nodes = [
            f"%y = Conv[dilations = [1, 1], group = {group}, kernel_shape = [1, 1], pads = [0, 0, 0, 0], "
            f"strides = [1, 1]](%x, %w)",
            "%z = Reshape[allowzero = 0](%y, %s)",
        ]
        return info(nodes, [f"%w[INT8, {weight}]", "%s[INT64, 3]"], {"s": "1, 8, 192"}, x="1x8x8x12")

    assert problems(graph(12, "1x1x1x24")) == ["z: Reshape of [1, 8, 8, 12] to [1, 8, 192]"]
    assert problems(graph(1, "1x1x12x24")) == []


def test_a_convolution_reads_its_pads_as_onnx_orders_them_begins_then_ends() -> None:
    def graph(pads: str) -> str:
        nodes = [
            f"%y = Conv[dilations = [1, 1], group = 1, kernel_shape = [7, 3], pads = [{pads}], "
            "strides = [1, 1]](%x, %w)",
            "%z = Add[quant_type = 'S8'](%x, %y)",
        ]
        return info(nodes, ["%w[INT8, 7x3x12x12]"], x="1x128x256x12")

    assert problems(graph("3, 1, 3, 1")) == []
    assert problems(graph("3, 1, 2, 1")) == ["z: Add broadcasts [1, 128, 256, 12] with [1, 127, 256, 12]"]


def test_a_streamed_step_is_followed_through_its_cache_and_a_pool() -> None:
    """Eight frames a step, eight kept ahead of a kernel of nine, two pooled into one: the constant behind them is
    still checked."""

    def graph(window: int, constant: str) -> str:
        nodes = [
            f"%c = StreamingCache[frame_axis = 1, quant_type = 'S8', window_size = {window}](%x)",
            "%y = Conv[dilations = [1], group = 24, kernel_shape = [9], pads = [0, 0], strides = [1]](%c, %w)",
            "%p = AveragePool[ceil_mode = 0, kernel_shape = [2], pads = [0, 0], strides = [2]](%y)",
            "%n = BiasNorm[axis = -1](%p, %s, %b)",
            "%z = Mul[quant_type = 'S8'](%n, %k)",
            "%r = Reshape[allowzero = 0](%z, %t)",
        ]
        declared = ["%w[INT8, 9x24x1]", f"%k[INT8, {constant}]", "%t[INT64, 2]"]
        return info(nodes, declared, {"t": "4, 24"}, x="1x8x24")

    assert problems(graph(9, "1x1x24")) == []
    assert problems(graph(9, "24x1"))[0] == "z: Mul broadcasts [1, 4, 24] with [24, 1]"
    assert problems(graph(13, "1x1x24")) == ["r: Reshape of [1, 6, 24] to [4, 24]"]


def test_an_op_the_replay_does_not_know_leaves_its_output_unchecked() -> None:
    nodes = ["%h = GRU[hidden_size = 8](%x)", "%y = Reshape[allowzero = 0](%h, %s)"]
    assert problems(info(nodes, ["%s[INT64, 2]"], {"s": "1, 5"})) == []
