"""srpipe.tasks.command.ctc.model.skips: while the net learns, its blocks, its attention's weights and its scores of
distance are left out at the rates the config names, the same ones when the step is run again, and nothing else is."""

from __future__ import annotations

import pytest

torch = pytest.importorskip("torch")

from srpipe.tasks.command import ctc  # noqa: E402
from srpipe.tasks.command.ctc.model import encoder, skips  # noqa: E402


@pytest.fixture
def net_and_x() -> tuple:
    cfg = ctc.configured(["recipe=zipformer"]) | {"rnnt": None}
    cfg["model"] |= {"width": 32, "ff_width": 48}
    torch.manual_seed(1)
    net = encoder.build(cfg)
    with torch.no_grad():
        for shared in (m for m in net.modules() if isinstance(m, skips.SharedAttention)):
            shared.weights.places.weight.mul_(20.0)
    return net, torch.randn(3, encoder.n_dims(cfg), 4 * cfg["chunk_hops"])


def heard(net, x, step: int = 1, part: int = 0, use: bool = True, **rates: float):
    """The net's logits with the named rates held at every step and every other rate at zero."""
    spec = {"use": use, "rates": {name: [[0, rate]] for name, rate in rates.items()}}
    with torch.no_grad(), skips.skipping(net, spec, step, 7, part):
        out = net(x)
    assert not any(m._forward_hooks or m._forward_pre_hooks for m in net.modules())
    return out


def test_nothing_is_left_out_unless_asked(net_and_x) -> None:
    net, x = net_and_x
    with torch.no_grad():
        plain = net(x)
    torch.testing.assert_close(heard(net, x), plain)
    torch.testing.assert_close(heard(net, x, use=False, ff2=1.0, weights=0.5), plain)
    with torch.no_grad(), skips.skipping(net, None, 1, 7):
        torch.testing.assert_close(net(x), plain)


def test_a_step_run_again_leaves_out_the_same_and_another_step_or_part_others(net_and_x) -> None:
    net, x = net_and_x
    rates = {"weights": 0.3, "attention": 0.4, "conv": 0.4, "ff2": 0.4, "ff3": 0.4}
    once = heard(net, x, **rates)
    assert torch.equal(heard(net, x, **rates), once)
    assert not torch.allclose(heard(net, x, step=2, **rates), once)
    assert not torch.allclose(heard(net, x, part=1, **rates), once)


@pytest.mark.parametrize(
    ("rate", "ends"),
    [
        ("attention", ("mixer.nonlinear.proj", "mixer.first.proj", "mixer.second.proj")),
        ("conv", ("conv1.out", "conv2.out")),
        ("ff2", ("ff2.down",)),
        ("ff3", ("ff3.down",)),
        ("places", ("mixer.weights.places",)),
    ],
)
def test_what_is_left_out_is_that_part_alone(net_and_x, rate: str, ends: tuple[str, ...]) -> None:
    net, x = net_and_x
    left_out = heard(net, x, **{rate: 1.0})
    with torch.no_grad():
        whole = net(x)
        for name, p in net.named_parameters():
            if name.rsplit(".", 1)[0].endswith(ends):
                p.zero_()
        torch.testing.assert_close(left_out, net(x))
    assert not torch.allclose(left_out, whole)


def test_the_attention_keeps_its_mean_when_thinned_and_its_gated_part_may_read_every_frame_alike(net_and_x) -> None:
    net, x = net_and_x
    given = []
    layer = net.stacks[0].layers[0]
    hooks = [m.register_forward_pre_hook(lambda _m, g: given.append(g[1])) for m in (layer.mixer.first,)]
    with torch.no_grad(), skips.skipping(net, {"use": True, "rates": {"weights": [[0, 0.5]]}}, 1, 7):
        net(x)
    for hook in hooks:
        hook.remove()
    assert 0.48 < float((given[0] == 0).float().mean()) < 0.52
    assert 0.95 < float(given[0].sum(-1).mean()) < 1.05
    weights = torch.tensor([[0.0, 0.7, 0.2, 0.0, 0.1]])
    _, even = skips.evened(None, (None, weights))
    torch.testing.assert_close(even, torch.tensor([[0.0, 1.0, 1.0, 0.0, 1.0]]) / 3)
    assert not torch.allclose(heard(net, x, even=1.0), heard(net, x))


def test_a_rate_moves_in_lines_between_its_points_and_an_unknown_name_is_refused(net_and_x) -> None:
    points = [[0, 0.2], [4000, 0.05], [16000, 0.0]]
    seen = [skips.rate_at(points, step) for step in (0, 2000, 4000, 10000, 16000, 40000)]
    assert seen == pytest.approx([0.2, 0.125, 0.05, 0.025, 0.0, 0.0])
    with pytest.raises(ValueError, match="ff1"):
        heard(*net_and_x, ff1=0.5)


def test_the_peak_tells_an_attention_that_reads_every_frame_from_one_closed_on_a_frame(net_and_x) -> None:
    net, x = net_and_x
    weights = [m for m in net.modules() if isinstance(m, skips.ChunkWeights)]

    def peaks_at(std: float) -> list[float]:
        for m in weights:
            m.proj.weight.data.normal_(std=std)
            m.proj.bias.data.zero_()
        with torch.no_grad(), skips.peaks_kept(net) as peaks:
            net(x)
        assert len(peaks) == len(weights)
        return [float(p) for p in peaks]

    assert all(p == pytest.approx(1 / m.window, abs=1e-5) for p, m in zip(peaks_at(0.0), weights, strict=True))
    assert min(peaks_at(9.0)) > 0.5
