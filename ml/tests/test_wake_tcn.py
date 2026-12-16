"""The wake TCN is causal with the receptive field its dilations give, the premise of streaming it hop by hop."""

from __future__ import annotations

import pytest

torch = pytest.importorskip("torch")

from srpipe.core.config import load_yaml  # noqa: E402
from srpipe.tasks.wake import quant  # noqa: E402
from srpipe.tasks.wake.model import tcn  # noqa: E402


@pytest.fixture(params=["relu", "gated"])
def net(request):
    torch.manual_seed(1)
    cfg = load_yaml(quant.CONFIG)
    cfg["model"]["unit"] = request.param
    return quant.build(cfg).eval()


def test_no_output_reads_a_later_hop(net) -> None:
    x = torch.randn(1, net.inp.in_channels, 300)
    later = x.clone()
    later[..., 200:] += 5.0
    with torch.no_grad():
        assert torch.equal(net(x)[..., :200], net(later)[..., :200])
        assert not torch.equal(net(x)[..., 200:], net(later)[..., 200:])


def test_an_output_reads_exactly_its_receptive_field(net) -> None:
    rf = net.receptive_field_hops
    assert rf == 127
    x = torch.randn(1, net.inp.in_channels, 300)
    t = 299
    inside, outside = x.clone(), x.clone()
    inside[..., t - rf + 1] += 5.0
    outside[..., t - rf] += 5.0
    with torch.no_grad():
        assert net(inside)[..., t] != net(x)[..., t]
        assert torch.equal(net(outside)[..., t], net(x)[..., t])


def test_a_shut_gate_lets_nothing_of_its_block_through() -> None:
    """What the other half hears reaches the sum only as far as the gate opens, and never by more than one."""
    torch.manual_seed(2)
    block, x = tcn.GatedBlock(8, 3, 2).eval(), torch.randn(1, 8, 40)
    with torch.no_grad():
        heard, gate = block.conv(torch.nn.functional.pad(x, (4, 0))).chunk(2, dim=1)
        torch.testing.assert_close(block(x) - x, torch.tanh(heard) * torch.sigmoid(gate))
        block.conv.weight *= 50.0
        assert (block(x) - x).abs().max() <= 1.0 + 1e-6
        block.conv.weight[8:] = 0.0
        block.conv.bias[8:] = -60.0
        torch.testing.assert_close(block(x), x)
        block.conv.bias[8:] = 60.0
        assert (block(x) - x).abs().max() > 0.5


def test_a_net_of_an_unknown_unit_is_refused() -> None:
    with pytest.raises(ValueError, match="gated"):
        tcn.Tcn(4, 4, 3, [1], unit="glu")
