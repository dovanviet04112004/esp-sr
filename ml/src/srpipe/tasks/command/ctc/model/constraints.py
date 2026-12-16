"""Where the ctc net's activations carry Zipformer's Balancer and Whitener while it learns (KEHOACH 3.12): terms on the
gradient alone (core.activation_constraints), so nothing of them is in the net or on the chip."""

from __future__ import annotations

from collections.abc import Callable, Iterator
from contextlib import contextmanager

import numpy as np
from torch import Tensor, nn

from srpipe.core.activation_constraints import balanced, limited, whitened
from srpipe.tasks.command.ctc.model import encoder
from srpipe.tasks.command.ctc.model.attention import SharedAttention

INPUT = "normed"  # held where it goes into its module
WHOLE = slice(None)
NAMES = {"hidden", "ff1", "ff2", "ff3", "gate", "depthwise", "mixer", INPUT, "layer"}
NAMES |= {"keys", "scores", "tanh", "seen", "nonlinear", "attention"}  # of the zipformer mixer
NAMES |= {"front_first", "front", "projected"}  # the convolutions ahead of the layers, and what they give


def places(net: encoder.CtcNet) -> Iterator[tuple[str, nn.Module, slice]]:
    """Every activation train.constraints may hold: the name its places give it, the module it comes out of and which
    of its channels."""
    first, *others = net.front.convs
    yield "front_first", first, WHOLE
    yield from (("front", conv, WHOLE) for conv in others)
    yield "projected", net.front.proj, WHOLE
    for layer in (layer for stack in net.stacks for layer in stack.layers):
        for k, ff in enumerate((layer.ff1, layer.ff2, layer.ff3), start=1):
            yield from (("hidden", ff.up, WHOLE), (f"ff{k}", ff, WHOLE))
        for conv in (layer.conv1, layer.conv2):
            yield "gate", conv.gate_filter, slice(conv.gate_filter.in_channels)
            yield "depthwise", conv.depthwise, WHOLE
        if isinstance(shared := layer.mixer, SharedAttention):
            each, hidden = shared.weights.heads * shared.weights.query, shared.nonlinear.hidden
            yield "keys", shared.weights.proj, slice(each, 2 * each)
            yield "scores", shared.weights.scores, WHOLE
            yield "tanh", shared.nonlinear.gated, slice(hidden)
            yield "seen", shared.nonlinear.gated, slice(hidden, 2 * hidden)
            yield "nonlinear", shared.nonlinear, WHOLE
            yield from (("attention", block, WHOLE) for block in (shared.first, shared.second))
        else:
            yield "mixer", layer.mixer, WHOLE
        yield from ((INPUT, layer.norm, WHOLE), ("layer", layer, WHOLE))


def ramped(limit: float | list[float], share: float) -> float:
    """limit, or where a line from its first number to its second stands after share of the way."""
    return limit if isinstance(limit, int | float) else limit[0] + (limit[1] - limit[0]) * share


def term_of(place: dict, spec: dict, step: int, rng: np.random.Generator) -> Callable | None:
    """The gradient of an activation at place as a function of both, with the terms this step draws, its limits as far
    along as the place's ramp_steps, or spec's, have it; None when it draws none."""
    whitener, balancer = spec["whitener"], spec["balancer"]
    share, drawn = (min(1.0, step / of.get("ramp_steps", spec["ramp_steps"])) for of in (place, balancer))
    whiten = "uneven" in place and rng.random() < whitener["draw"]
    balance = "positive" in place and rng.random() < ramped(place.get("draw", balancer["draw"]), drawn)
    limit = "apart" in place and rng.random() < place["draw"]
    if not (whiten or balance or limit):
        return None

    def term(x: Tensor, grad: Tensor) -> Tensor:
        if whiten:
            strength = place.get("strength", whitener["strength"])
            grad = whitened(x, grad, ramped(place["uneven"], share), strength, place.get("groups", 1))
        if balance:
            bounds = ([ramped(v, share) for v in place[key]] for key in ("positive", "magnitude"))
            grad = balanced(x, grad, *bounds, balancer["strength"])
        if limit:
            grad = limited(x, grad, place["apart"], place["weight"])
        return grad

    return term


def carry(x: Tensor, term: Callable, channels: slice) -> None:
    """Pass the gradient of these channels of x through term on its way back."""
    seen = x.detach()[:, channels]

    def back(grad: Tensor) -> Tensor:
        changed = grad.clone()
        changed[:, channels] = term(seen, grad[:, channels])
        return changed

    x.register_hook(back)


@contextmanager
def constrained(net: encoder.CtcNet, spec: dict | None, step: int, seed: int) -> Iterator[None]:
    """Inside, a forward's activations carry spec's terms, the limits as step finds them; nothing without a spec that
    is used. The draws come from seed and step alone, so a resumed run draws them again."""
    hooks = []
    if spec is not None and spec["use"]:
        if unknown := set(spec["places"]) - NAMES:
            raise ValueError(f"train.constraints.places {sorted(unknown)}: the ctc net has {sorted(NAMES)}")
        rng = np.random.default_rng((seed, step))
        for name, module, channels in places(net):
            term = term_of(spec["places"].get(name, {}), spec, step, rng)
            if term is None:
                continue
            if name == INPUT:
                hook = module.register_forward_pre_hook(lambda _m, given, t=term, c=channels: carry(given[0], t, c))
            else:
                hook = module.register_forward_hook(lambda _m, _in, out, t=term, c=channels: carry(out, t, c))
            hooks.append(hook)
    try:
        yield
    finally:
        for hook in hooks:
            hook.remove()
