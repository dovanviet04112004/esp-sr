"""ScaledAdam steps in proportion to a tensor's size, grows or shrinks it as a whole, steps single numbers slower, holds
a gradient past the last window's median, skips one that is not finite, and goes on from its saved state as if
unbroken."""

from __future__ import annotations

import copy

import pytest

torch = pytest.importorskip("torch")

from srpipe.core.scaled_adam import ScaledAdam  # noqa: E402

LR = 0.04


def one_step(p: torch.nn.Parameter, grad: torch.Tensor, **options) -> torch.Tensor:
    """How far one step moves p along grad."""
    before = p.detach().clone()
    optimiser = ScaledAdam([p], lr=LR, **options)
    p.grad = grad
    optimiser.step()
    return p.detach() - before


def test_a_step_is_the_same_share_of_a_tensor_whatever_its_size() -> None:
    torch.manual_seed(0)
    base, grad = torch.randn(8, 5), torch.randn(8, 5)
    small, large = (one_step(torch.nn.Parameter(k * base), grad) for k in (0.1, 1.0))
    torch.testing.assert_close(10 * small, large)
    rms = base.pow(2).mean().sqrt()
    torch.testing.assert_close(large, -LR * 0.1 * rms * grad.sign(), rtol=1e-4, atol=1e-6)


def test_a_single_number_steps_at_the_slower_rate_and_stays_within_its_limit() -> None:
    moved = one_step(torch.nn.Parameter(torch.tensor([2.0])), torch.tensor([3.0]))
    assert moved.item() == pytest.approx(-LR * 0.1 * 0.1, rel=1e-3)
    p = torch.nn.Parameter(torch.tensor([9.9999]))
    one_step(p, torch.tensor([-1.0]))
    assert p.item() == 10.0


def test_the_scale_step_moves_a_tensor_along_itself_every_fourth_step() -> None:
    """Against the same steps without it: nothing for three, then the tensor longer by its own direction."""
    torch.manual_seed(1)
    start = torch.randn(64)
    with_it, without = torch.nn.Parameter(start.clone()), torch.nn.Parameter(start.clone())
    pairs = [(with_it, ScaledAdam([with_it], lr=LR)), (without, ScaledAdam([without], lr=LR, scale_lr=0.0))]
    gaps = []
    for _ in range(4):
        for p, optimiser in pairs:
            p.grad = -start
            optimiser.step()
        gaps.append((with_it - without).detach())
    assert all(float(g.abs().max()) == 0 for g in gaps[:3])
    along = torch.dot(gaps[3], start) / (gaps[3].norm() * start.norm())
    assert float(along) > 0.99


def test_a_tensor_at_zero_leaves_it_in_hundreds_of_steps() -> None:
    """Its first steps are shares of rms_range's least, then each a share of what it has become."""
    p, sizes = torch.nn.Parameter(torch.zeros(16)), []
    optimiser = ScaledAdam([p], lr=LR)
    for _ in range(600):
        p.grad = torch.where(torch.arange(16) % 2 == 0, 1.0, -1.0)
        optimiser.step()
        sizes.append(p.detach().abs().max().item())
    assert 0 < sizes[99] < 1e-3 and sizes[-1] > 0.1


def test_a_gradient_far_past_the_last_windows_median_is_held_and_one_not_finite_is_skipped() -> None:
    torch.manual_seed(2)
    p = torch.nn.Parameter(torch.randn(32))
    optimiser = ScaledAdam([p], lr=LR, clip_window=10)
    group = optimiser.param_groups[0]
    for _ in range(10):
        p.grad = torch.randn(32)
        optimiser.step()
    limit = group["norm_limit"]
    assert 0 < limit < float("inf") and group["norms"] == []
    p.grad = 1000 * torch.randn(32)
    share = optimiser._clipped_share([p], group)
    assert share * float((p.grad * optimiser.state[p]["rms"]).norm()) == pytest.approx(limit, rel=1e-4)
    p.grad = torch.full((32,), float("nan"))
    assert optimiser._clipped_share([p], group) == 0.0


def test_a_saved_state_goes_on_as_if_unbroken() -> None:
    def grads(step: int) -> list[torch.Tensor]:
        g = torch.Generator().manual_seed(step)
        return [torch.randn(6, 4, generator=g), torch.randn(1, generator=g)]

    def run(steps: range, params: list, optimiser: ScaledAdam) -> None:
        for step in steps:
            for p, g in zip(params, grads(step), strict=True):
                p.grad = g
            optimiser.step()

    torch.manual_seed(3)
    whole = [torch.nn.Parameter(torch.randn(6, 4)), torch.nn.Parameter(torch.ones(1))]
    broken = copy.deepcopy(whole)
    run(range(37), whole, ScaledAdam(whole, lr=LR, clip_window=7))
    first = ScaledAdam(broken, lr=LR, clip_window=7)
    run(range(17), broken, first)
    second = ScaledAdam(broken, lr=LR, clip_window=7)
    second.load_state_dict(copy.deepcopy(first.state_dict()))
    run(range(17, 37), broken, second)
    assert all(torch.equal(a, b) for a, b in zip(whole, broken, strict=True))
