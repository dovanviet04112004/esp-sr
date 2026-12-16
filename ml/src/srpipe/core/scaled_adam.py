"""ScaledAdam, the optimiser of Zipformer (Yao et al., ICLR 2024, appendix A.1; KEHOACH 3.12)."""

from __future__ import annotations

import math
import statistics
from collections.abc import Callable, Iterable

import torch
from torch import Tensor

GRADIENT_FLOOR = 1e-8
NORM_FLOOR = 1e-20


class ScaledAdam(torch.optim.Optimizer):
    """Adam whose step on a tensor is a share of the tensor's root mean square, kept within rms_range, with another
    step scale_lr as fast, every scale_every steps, that grows or shrinks the tensor as a whole; a single number, at
    most scalar_limit, steps as in Adam at that slower rate. A gradient's norm is held to clip medians of those of the
    last clip_window steps, the first window free."""

    def __init__(
        self,
        params: Iterable[Tensor],
        lr: float,
        betas: tuple[float, float] = (0.9, 0.98),
        scale_lr: float = 0.1,
        rms_range: tuple[float, float] = (1e-5, 3.0),
        scalar_limit: float = 10.0,
        scale_every: int = 4,
        clip: float = 2.0,
        clip_window: int = 100,
    ) -> None:
        defaults = {"lr": lr, "betas": betas, "scale_lr": scale_lr, "rms_range": rms_range}
        defaults |= {"scalar_limit": scalar_limit, "scale_every": scale_every, "clip": clip, "clip_window": clip_window}
        super().__init__(params, defaults)
        for group in self.param_groups:
            group["norms"], group["norm_limit"] = [], math.inf

    @torch.no_grad()
    def step(self, closure: Callable | None = None) -> None:
        for group in self.param_groups:
            held = [p for p in group["params"] if p.grad is not None]
            for p in held:
                if not self.state[p]:
                    self._start(p, group)
            share = self._clipped_share(held, group)
            for p in held:
                move = self._scalar_move if p.numel() == 1 else self._tensor_move
                move(p, p.grad * share, self.state[p], group)

    def _start(self, p: Tensor, group: dict) -> None:
        state = self.state[p]
        state["step"], state["momentum"], state["square"] = 0, torch.zeros_like(p), torch.zeros_like(p)
        if p.numel() > 1:
            state["rms"] = p.pow(2).mean().sqrt()
            state["scale_grads"] = torch.zeros(group["scale_every"], device=p.device)
            state["scale_square"] = torch.zeros((), device=p.device)

    def _clipped_share(self, held: list[Tensor], group: dict) -> float:
        """What the gradients are multiplied by: their norm, each tensor's weighed by its root mean square, held to the
        limit the last full window set; zero for a gradient that is not finite."""
        total = torch.zeros((), device=held[0].device)
        for p in held:
            weight = group["scale_lr"] if p.numel() == 1 else self.state[p]["rms"]
            total += (p.grad * weight).pow(2).sum()
        norm = math.sqrt(float(total))
        if not math.isfinite(norm):
            return 0.0
        share = min(1.0, group["norm_limit"] / (norm + NORM_FLOOR))
        group["norms"].append(norm)
        if len(group["norms"]) == group["clip_window"]:
            group["norm_limit"], group["norms"] = group["clip"] * statistics.median(group["norms"]), []
        return share

    def _scalar_move(self, p: Tensor, grad: Tensor, state: dict, group: dict) -> None:
        beta1, beta2 = group["betas"]
        state["step"] += 1
        state["square"].mul_(beta2).addcmul_(grad, grad, value=1 - beta2)
        size = (state["square"] / (1 - beta2 ** state["step"])).sqrt() + GRADIENT_FLOOR
        rate = group["lr"] * group["scale_lr"] * (1 - beta1)
        state["momentum"].mul_(beta1).addcdiv_(grad, size, value=-rate)
        p.add_(state["momentum"]).clamp_(-group["scalar_limit"], group["scalar_limit"])

    def _tensor_move(self, p: Tensor, grad: Tensor, state: dict, group: dict) -> None:
        beta1, beta2 = group["betas"]
        every, at = group["scale_every"], state["step"] % group["scale_every"]
        state["momentum"].mul_(beta1)
        state["scale_grads"][at] = (p * grad).sum()
        state["step"] += 1
        if at == every - 1:
            state["rms"].copy_(p.pow(2).mean().sqrt())
            state["momentum"].add_(p * self._scale_step(state, group), alpha=1 - beta1)
        state["square"].mul_(beta2).addcmul_(grad, grad, value=1 - beta2)
        size = (state["square"] / (1 - beta2 ** state["step"])).sqrt() + GRADIENT_FLOOR
        rate = group["lr"] * (1 - beta1) * state["rms"].clamp(min=group["rms_range"][0])
        state["momentum"].sub_(grad / size * rate)
        p.add_(state["momentum"])

    def _scale_step(self, state: dict, group: dict) -> Tensor:
        """The share a tensor grows by, from the gradient of its scale over the last scale_every steps; outside
        rms_range it only moves back in."""
        every, beta2 = group["scale_every"], group["betas"][1] ** group["scale_every"]
        grads, least_most = state["scale_grads"], group["rms_range"]
        state["scale_square"].mul_(beta2).add_(grads.pow(2).mean(), alpha=1 - beta2)
        size = (state["scale_square"] / (1 - beta2 ** (state["step"] // every))).sqrt() + GRADIENT_FLOOR
        rate = group["lr"] * group["scale_lr"]
        step = -rate * grads.sum() / size
        step = torch.where(state["rms"] < least_most[0], torch.full_like(step, rate * every), step)
        return torch.where(state["rms"] > least_most[1], torch.full_like(step, -rate * every), step)
