"""srpipe.tasks.command.ctc.model.constraints: the Balancer and the Whitener change a step's gradients alone, at the
places the config names, the same ones when the step is run again."""

from __future__ import annotations

import pytest

torch = pytest.importorskip("torch")

from srpipe.core.config import load_yaml  # noqa: E402
from srpipe.tasks.command import ctc  # noqa: E402
from srpipe.tasks.command.ctc.model import constraints, encoder  # noqa: E402


@pytest.fixture
def cfg() -> dict:
    cfg = load_yaml(ctc.CONFIG)
    cfg["model"]["norm"], cfg["rnnt"] = "bias", None
    return cfg


def gradients(cfg: dict, spec: dict | None, step: int = 1) -> tuple[float, dict]:
    torch.manual_seed(1)
    net, x = encoder.build(cfg), torch.randn(2, encoder.n_dims(cfg), 4 * cfg["chunk_hops"])
    with constraints.constrained(net, spec, step, seed=7):
        loss = net(x).square().mean()
    loss.backward()
    assert not any(m._forward_hooks or m._forward_pre_hooks for m in net.modules())
    return float(loss.detach()), {name: p.grad.clone() for name, p in net.named_parameters() if p.grad is not None}


def used(cfg: dict, **places: dict) -> dict:
    """The config's constraints in use, at places alone when there are any, each worked out at every step."""
    spec = cfg["train"]["constraints"] | {"use": True}
    spec |= {"balancer": {"strength": 0.04, "draw": 1.0}, "whitener": {"strength": 0.01, "draw": 1.0}}
    return spec | ({"places": places} if places else {})


def test_the_constraints_change_the_gradients_and_never_the_loss(cfg) -> None:
    loss, plain = gradients(cfg, None)
    for spec, apart in ((cfg["train"]["constraints"], False), (used(cfg), True)):
        held_loss, held = gradients(cfg, spec)
        assert held_loss == loss and held.keys() == plain.keys()
        assert any(not torch.equal(held[name], grad) for name, grad in plain.items()) is apart
        assert all(bool(torch.isfinite(grad).all()) for grad in held.values())


def test_a_place_reaches_the_modules_behind_it_alone(cfg) -> None:
    _, plain = gradients(cfg, None)
    _, held = gradients(cfg, used(cfg, hidden={"positive": [0.6, 0.7], "magnitude": [2.0, 3.0]}))
    last = "stacks.3.layers.0."
    assert not torch.equal(held[last + "ff3.up.weight"], plain[last + "ff3.up.weight"])
    for name in ("ff3.down.weight", "norm.bias", "bypass"):
        assert torch.equal(held[last + name], plain[last + name])


def test_the_front_is_held_at_its_convolutions_and_at_what_it_projects(cfg) -> None:
    cfg["model"]["front_norm"] = True
    _, plain = gradients(cfg, None)
    behind = {"front_first": {"convs.0"}, "front": {"convs.0", "convs.1", "convs.2"}}
    behind["projected"] = behind["front"] | {"proj"}
    for place, modules in behind.items():
        _, held = gradients(cfg, used(cfg, **{place: {"positive": [0.6, 0.7], "magnitude": [2.0, 3.0]}}))
        changed = {name.rpartition(".")[0] for name, grad in plain.items() if not torch.equal(held[name], grad)}
        assert changed == {f"front.{m}" for m in modules}


def test_a_place_may_reach_its_last_limits_sooner_than_the_others(cfg) -> None:
    ramp = {"positive": [0.6, 0.7], "magnitude": [[0.0, 2.0], 3.0]}
    end = {"positive": [0.6, 0.7], "magnitude": [2.0, 3.0]}
    (_, there), (_, sooner), (_, later) = (
        gradients(cfg, used(cfg, hidden=place), step=5) for place in (end, ramp | {"ramp_steps": 5}, ramp)
    )
    assert all(torch.equal(there[name], grad) for name, grad in sooner.items())
    assert any(not torch.equal(there[name], grad) for name, grad in later.items())


def test_the_gate_is_held_and_what_it_gates_is_not(cfg) -> None:
    _, plain = gradients(cfg, None)
    _, held = gradients(cfg, used(cfg, gate={"positive": [0.6, 0.7], "magnitude": [2.0, 3.0]}))
    name, width = "stacks.3.layers.0.conv2.gate_filter.weight", cfg["model"]["width"]
    assert torch.equal(held[name][width:], plain[name][width:])
    assert not torch.equal(held[name][:width], plain[name][:width])


def test_the_zipformer_mixer_is_held_at_its_keys_and_not_at_its_queries(cfg) -> None:
    cfg["model"]["mixer"] = "zipformer"
    spec, name = cfg["model"]["shared_attention"], "stacks.3.layers.0.mixer.weights.proj.weight"
    _, plain = gradients(cfg, None)
    _, held = gradients(cfg, used(cfg, keys={"uneven": 1.0, "groups": spec["heads"]}))
    each = spec["heads"] * spec["query"]
    assert torch.equal(held[name][:each], plain[name][:each]) and torch.equal(
        held[name][2 * each :], plain[name][2 * each :]
    )
    assert not torch.equal(held[name][each : 2 * each], plain[name][each : 2 * each])
    _, every = gradients(cfg, used(cfg))
    assert all(bool(torch.isfinite(grad).all()) for grad in every.values())


def test_a_step_run_again_draws_the_same_places_and_another_step_others(cfg) -> None:
    spec = cfg["train"]["constraints"] | {"use": True}
    (_, first), (_, again), (_, other) = (gradients(cfg, spec, step) for step in (3, 3, 4))
    assert all(torch.equal(first[name], grad) for name, grad in again.items())
    assert any(not torch.equal(first[name], grad) for name, grad in other.items())


def test_a_limit_moves_in_a_line_and_stays_at_its_end() -> None:
    assert [constraints.ramped([7.5, 15.0], share) for share in (0.0, 0.5, 1.0)] == [7.5, 11.25, 15.0]
    assert constraints.ramped(2.0, 0.3) == 2.0


def test_a_place_the_net_has_not_is_refused(cfg) -> None:
    with pytest.raises(ValueError, match="hiden"):
        gradients(cfg, used(cfg, hiden={"uneven": 2.0}))


def test_the_attentions_scores_are_held_by_its_own_projections_alone(cfg) -> None:
    """Scores inside the limit leave every gradient as it was; past it only what makes the scores learns of it, not what
    the attention reads nor the front below."""
    cfg["model"] |= {"mixer": "zipformer", "front_norm": True}

    def taught(spec: dict | None, step: int = 0) -> tuple[float, dict]:
        torch.manual_seed(1)
        net, x = encoder.build(cfg), torch.randn(2, encoder.n_dims(cfg), 4 * cfg["chunk_hops"])
        with constraints.held_open(net, spec, step):
            loss = net(x).square().mean()
        loss.backward()
        assert not any(m._forward_hooks for m in net.modules())
        return float(loss.detach()), {name: p.grad for name, p in net.named_parameters() if p.grad is not None}

    loss, plain = taught(None)
    tight = {"use": True, "apart": [0.01, 1e6], "weight": 0.5, "ramp_steps": 100}
    for spec, step in ((tight, 100), (tight | {"use": False}, 0)):
        assert all(torch.equal(grad, plain[name]) for name, grad in taught(spec, step)[1].items())
    held_loss, held = taught(tight)
    changed = {name.rpartition(".")[0] for name, grad in plain.items() if not torch.equal(grad, held[name])}
    layers = [f"stacks.{k}.layers.{n}" for k, s in enumerate(cfg["model"]["stacks"]) for n in range(s["layers"])]
    assert changed == {f"{layer}.mixer.weights.{part}" for layer in layers for part in ("proj", "places")}
    assert held_loss == loss


def test_the_limit_on_scores_brings_an_attention_that_closed_open_again(cfg) -> None:
    cfg["model"]["mixer"] = "zipformer"
    torch.manual_seed(3)
    weights = encoder.mixer_of(cfg, 1).weights
    x = torch.randn(2, cfg["model"]["width"], 10 * weights.frames)
    with torch.no_grad():
        weights.proj.weight.mul_(6.0)
    optimiser = torch.optim.Adam(weights.parameters(), lr=1e-3)
    spec = {"use": True, "apart": [6.0, 25.0], "weight": 0.5, "ramp_steps": 11000}

    def spread() -> float:
        return float(weights.scores(x).detach().std(-1).mean())

    before = spread()
    for _ in range(300):
        optimiser.zero_grad()
        with constraints.held_open(weights, spec, 0):
            (weights(x) * 0.0).sum().backward()
        optimiser.step()
    assert before > 6.0 and spread() < 3.5
