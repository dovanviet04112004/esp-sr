"""What Zipformer leaves out at random while the ctc net learns, most of it over the first thousands of steps (KEHOACH
3.12). Without it the attention of every layer closes on single frames before the net has learnt a unit, and a layer
magnifies what comes back through it. Nothing of it is in the net or on the chip."""

from __future__ import annotations

from collections.abc import Callable, Iterator
from contextlib import contextmanager

import numpy as np
import torch
from torch import Tensor, nn

from srpipe.tasks.command.ctc.model import encoder
from srpipe.tasks.command.ctc.model.attention import ChunkWeights, SharedAttention

NAMES = ("weights", "even", "places", "attention", "conv", "ff2", "ff3")


def rate_at(points: list[list[float]], step: int) -> float:
    """Where a line through (step, rate) points stands at step, flat outside them."""
    steps, rates = zip(*points, strict=True)
    return float(np.interp(step, steps, rates))


def evened(_module: nn.Module, given: tuple[Tensor, Tensor]) -> tuple[Tensor, Tensor]:
    """The gated attention's input with every weight it may read made alike: a mean over the frames it sees."""
    x, weights = given
    seen = (weights > 0).to(weights.dtype)
    return x, seen / seen.sum(-1, keepdim=True).clamp_min(1.0)


@contextmanager
def skipping(net: encoder.CtcNet, spec: dict | None, step: int, seed: int, part: int = 0) -> Iterator[None]:
    """Inside, a forward leaves out what spec's rates at step draw, sentence by sentence or for a whole layer; nothing
    without a spec that is used. The draws come from seed, step and the batch's part alone, so a resumed run draws them
    again."""
    hooks = []
    if spec is not None and spec["use"]:
        if unknown := set(spec["rates"]) - set(NAMES):
            raise ValueError(f"train.skips.rates {sorted(unknown)}: the ctc net has {', '.join(NAMES)}")
        rates = {name: rate_at(spec["rates"].get(name, [[0, 0.0]]), step) for name in NAMES}
        rng = np.random.default_rng((seed, step, part))
        dice = torch.Generator(next(net.parameters()).device).manual_seed(int(rng.integers(2**62)))

        def kept(shape: tuple[int, ...], like: Tensor, rate: float) -> Tensor:
            return (torch.rand(shape, generator=dice, device=like.device) >= rate).to(like.dtype)

        def thinned(_module: nn.Module, _given: tuple, weights: Tensor) -> Tensor:
            return weights * kept(weights.shape, weights, rates["weights"]) / (1.0 - rates["weights"])

        def silenced(rate: float) -> Callable:
            """A hook that drops a block's output for a sentence at rate, the same sentences wherever it is hooked."""
            drawn: list[Tensor] = []

            def hook(_module: nn.Module, _given: tuple, out: Tensor) -> Tensor:
                if not drawn:
                    drawn.append(kept((len(out), 1, 1), out, rate))
                return out * drawn[0]

            return hook

        for layer in (layer for stack in net.stacks for layer in stack.layers):
            even, blind = rng.random(2)
            if isinstance(shared := layer.mixer, SharedAttention):
                hooks.append(shared.weights.register_forward_hook(thinned))
                if even < rates["even"]:
                    hooks.append(shared.nonlinear.register_forward_pre_hook(evened))
                if blind < rates["places"]:
                    hooks.append(shared.weights.places.register_forward_hook(lambda _m, _given, out: out * 0.0))
                whole = silenced(rates["attention"])
                hooks += [b.register_forward_hook(whole) for b in (shared.nonlinear, shared.first, shared.second)]
            places = {"conv": (layer.conv1, layer.conv2), "ff2": (layer.ff2,), "ff3": (layer.ff3,)}
            hooks += [b.register_forward_hook(silenced(rates[name])) for name, of in places.items() for b in of]
    try:
        yield
    finally:
        for hook in hooks:
            hook.remove()


@contextmanager
def peaks_kept(net: encoder.CtcNet) -> Iterator[list[Tensor]]:
    """Inside, every forward adds to the yielded list, for each layer that attends, the mean over frames and heads of
    the largest weight a frame gives: near one, an attention that has closed on single frames."""
    peaks: list[Tensor] = []
    attending = [m for m in net.modules() if isinstance(m, ChunkWeights)]
    hooks = [m.register_forward_hook(lambda _m, _given, out: peaks.append(out.amax(-1).mean())) for m in attending]
    try:
        yield peaks
    finally:
        for hook in hooks:
            hook.remove()
