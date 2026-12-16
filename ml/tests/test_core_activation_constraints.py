"""srpipe.core.activation_constraints: the Balancer's and the Whitener's gradient terms are those of the losses the
Zipformer paper gives, and an activation within its bounds keeps its gradient."""

from __future__ import annotations

import math

import pytest

torch = pytest.importorskip("torch")

from srpipe.core import activation_constraints as constraints  # noqa: E402

ANYWHERE, ANY_SIZE = (0.0, 1.0), (0.0, 1e9)


def drawn(seed: int, channels: int = 6) -> tuple[torch.Tensor, torch.Tensor]:
    """An activation of channels of many means and sizes, and a gradient of it."""
    torch.manual_seed(seed)
    shape = (3, channels, 40)
    sizes, means = torch.logspace(-2, 2, channels)[:, None], torch.linspace(-2, 2, channels)[:, None]
    return (torch.randn(shape) + means) * sizes, torch.randn(shape) * torch.rand(3, 1, 40)


def balancer_loss(x: torch.Tensor, positive: tuple, magnitude: tuple) -> torch.Tensor:
    """Equation 9 of the paper, a channel at a time."""
    least, most = (math.atanh(2 * p - 1) / (math.sqrt(math.pi) * math.log(2)) for p in positive)
    low, high = (math.sqrt(math.pi / 2) * m for m in magnitude)
    rms, lean = x.pow(2).mean((0, 2)).sqrt(), x.mean((0, 2)) / x.var((0, 2), unbiased=False).sqrt()
    return (torch.log(rms.clamp(low, high) / rms)).abs() + (lean - lean.clamp(least, most)).abs()


def test_the_balancers_term_is_the_gradient_of_the_papers_loss_scaled_by_the_gradient_it_joins() -> None:
    x, grad = drawn(1)
    x, grad = x.double(), grad.double()
    positive, magnitude = (0.3, 0.7), (0.5, 5.0)
    leaf = x.clone().requires_grad_()
    balancer_loss(leaf, positive, magnitude).sum().backward()
    out = leaf.grad.abs().amax((0, 2)) > 1e-12
    assert int(out.sum()) > 0 and bool((balancer_loss(x, positive, magnitude) > 0).eq(out).all())
    push = leaf.grad * 0.04 / leaf.grad.pow(2).mean((0, 2), keepdim=True).sqrt().clamp_min(1e-20)
    got = constraints.balanced(x, grad, positive, magnitude, 0.04)
    torch.testing.assert_close(got, grad + grad.abs() * push, rtol=1e-6, atol=1e-9)


def test_the_whiteners_term_is_the_gradient_of_the_papers_metric_at_its_share_of_the_gradient() -> None:
    x, grad = drawn(2)
    x, grad = x.double(), grad.double()
    leaf = x.clone().requires_grad_()
    flat = leaf.transpose(1, 2).reshape(-1, x.shape[1])
    covariance = (flat - flat.mean(0)).T @ (flat - flat.mean(0))
    metric = covariance.pow(2).sum() / x.shape[1] / (covariance.diagonal().sum() / x.shape[1]) ** 2
    eigenvalues = torch.linalg.eigvalsh(covariance.detach())
    torch.testing.assert_close(metric.detach(), eigenvalues.pow(2).mean() / eigenvalues.mean() ** 2)
    metric.backward()
    push = leaf.grad * 0.01 * grad.norm() / leaf.grad.norm()
    below, above = float(metric.detach()) * 0.99, float(metric.detach()) * 1.01
    torch.testing.assert_close(constraints.whitened(x, grad, below, 0.01), grad + push, rtol=1e-6, atol=1e-9)
    assert torch.equal(constraints.whitened(x, grad, above, 0.01), grad)


def test_groups_of_channels_are_whitened_each_by_itself() -> None:
    """The metric takes each group's covariance alone, and all the groups' eigenvalues together."""
    x, grad = drawn(6)
    x, grad = x.double(), grad.double()
    leaf = x.clone().requires_grad_()
    metrics = []
    for group in leaf.chunk(3, dim=1):
        flat = group.transpose(1, 2).reshape(-1, 2)
        covariance = (flat - flat.mean(0)).T @ (flat - flat.mean(0))
        metrics.append((covariance.pow(2).sum(), covariance.diagonal().sum()))
    squares, trace = (sum(m[k] for m in metrics) for k in (0, 1))
    metric = squares / 6 / (trace / 6) ** 2
    metric.backward()
    push = leaf.grad * 0.02 * grad.norm() / leaf.grad.norm()
    got = constraints.whitened(x, grad, float(metric.detach()) * 0.99, 0.02, groups=3)
    torch.testing.assert_close(got, grad + push, rtol=1e-6, atol=1e-9)


def test_an_activation_within_its_bounds_or_a_frame_without_a_gradient_is_not_pushed() -> None:
    x, grad = drawn(3)
    assert torch.equal(constraints.balanced(x, grad, ANYWHERE, ANY_SIZE, 0.04), grad)
    grad[:, :, 7] = 0
    got = constraints.balanced(x, grad, (0.45, 0.55), (0.5, 0.6), 0.04)
    assert bool((got[:, :, 7] == 0).all()) and not torch.equal(got, grad)


def test_a_dead_channel_gives_finite_gradients() -> None:
    x, grad = drawn(4)
    x[:, 2] = 0
    for got in (constraints.balanced(x, grad, (0.3, 0.7), (0.5, 5.0), 0.04), constraints.whitened(x, grad, 1.0, 0.01)):
        assert bool(torch.isfinite(got).all())


def test_descending_the_terms_alone_brings_the_channels_back_into_their_bounds() -> None:
    x, _ = drawn(5)
    positive, magnitude, ones = (0.4, 0.6), (0.5, 2.0), torch.ones_like(x)
    before = float(balancer_loss(x, positive, magnitude).sum())
    for _ in range(4000):
        sizes = x.square().mean((0, 2), keepdim=True).sqrt()
        x = x - sizes * (constraints.balanced(x, ones, positive, magnitude, 0.04) - ones)
    assert float(balancer_loss(x, positive, magnitude).sum()) < 0.02 * before


def test_a_map_is_balanced_as_its_frames_and_bands_end_to_end() -> None:
    x, grad = drawn(7)
    batch, channels, frames = x.shape
    bands = 4
    assert frames % bands == 0
    folded = constraints.balanced(
        x.reshape(batch, channels, -1, bands), grad.reshape(batch, channels, -1, bands), (0.45, 0.55), (0.5, 0.6), 0.04
    )
    flat = constraints.balanced(x, grad, (0.45, 0.55), (0.5, 0.6), 0.04)
    torch.testing.assert_close(folded.reshape(x.shape), flat)


def test_channels_that_hardly_move_about_a_constant_are_brought_back_to_moving() -> None:
    """The front's end in the run of command.md 22: nine tenths of its power in what never changes."""
    torch.manual_seed(8)
    x = 0.3 * torch.randn(3, 6, 40) + torch.linspace(-2.0, 2.0, 6)[None, :, None]
    ones = torch.ones_like(x)

    def still(x: torch.Tensor) -> float:
        return float(x.mean((0, 2)).square().mean() / x.square().mean())

    assert still(x) > 0.9
    for _ in range(4000):
        x = x - 0.5 * (constraints.balanced(x, ones, (0.45, 0.55), (0.2, 4.0), 0.04) - ones)
    assert still(x) < 0.05


def test_what_stands_beyond_is_counted_off_the_mean_and_taught_beside_the_rest() -> None:
    x = torch.tensor([[4.0, -4.0, 0.0, 0.0], [9.0, -1.0, -1.0, -7.0]], requires_grad=True)
    assert float(constraints.beyond(x, 6.0).detach()) == pytest.approx((3.0 + 1.0) / 8)
    out = constraints.Beside.apply(2.0 * x, 5.0 * constraints.beyond(x, 6.0))
    torch.testing.assert_close(out, 2.0 * x)
    out.sum().backward()
    beside = torch.zeros(2, 4)
    beside[1] = 5.0 / 8 * torch.tensor([1.0, 0.0, 0.0, -1.0])
    torch.testing.assert_close(x.grad, 2.0 + beside)
