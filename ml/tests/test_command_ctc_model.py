"""The ctc net is MultiNet7's encoder frame, of its size at its widths, and never reads a later chunk, the premise of
streaming it by chunks; a lookahead starts as the identity, reads its frames ahead and none further, and streams as a
causal convolution that many frames late; its transducer is MultiNet7's predictor and joiner on our classes, and a
prefix never reads a later unit; pitch in every layer starts as the net without it, and neither it nor the attention
mixer, which reads its context of past frames and none further, reads a later chunk; Zipformer's activations, norm and
blend by channel compute what they say, never read a later chunk either, and are off unless asked for."""

from __future__ import annotations

import copy

import pytest

torch = pytest.importorskip("torch")

from srpipe.core.config import load_yaml  # noqa: E402
from srpipe.core.scaled_adam import ScaledAdam  # noqa: E402
from srpipe.tasks.command import ctc  # noqa: E402
from srpipe.tasks.command.ctc.model import encoder  # noqa: E402
from srpipe.tasks.command.ctc.postproc import ctc_score  # noqa: E402

MULTINET7_ENCODER_PARAMS = 1_896_000  # ADR-0013: 1.90 million, read from mn7_data
MULTINET7_WIDTHS = {"width": 128, "ff_width": 256}


@pytest.fixture
def cfg():
    return load_yaml(ctc.CONFIG)


@pytest.fixture
def net(cfg):
    torch.manual_seed(1)
    return encoder.build(cfg).eval()


@pytest.fixture
def multinet7(cfg):
    """The configured net at MultiNet7's widths, where its sizes read from MultiNet7's weights hold."""
    sized = copy.deepcopy(cfg)
    sized["model"] |= MULTINET7_WIDTHS
    return encoder.build(sized)


def trainable(module) -> int:
    return sum(p.numel() for p in module.parameters() if p.requires_grad)


def worst_prefix_gap(net, x, chunk_hops: int) -> float:
    """Largest change a chunk's outputs see when the input stops at the chunk's end."""
    with torch.no_grad():
        whole = net(x)
        gaps = []
        for end in range(chunk_hops, x.shape[-1], chunk_hops):
            frames = end // net.front.hop_stride
            gaps.append((net(x[..., :end]) - whole[..., :frames]).abs().max().item())
    return max(gaps)


def test_the_encoder_is_multinet7s_size_at_its_widths_and_the_head_its_units(cfg, net, multinet7) -> None:
    assert abs(trainable(multinet7.stacks) - MULTINET7_ENCODER_PARAMS) / MULTINET7_ENCODER_PARAMS < 0.005
    x = torch.randn(1, encoder.n_dims(cfg), 4 * cfg["chunk_hops"])
    with torch.no_grad():
        y = net(x)
    assert y.shape == (1, encoder.n_classes(), x.shape[-1] // net.front.hop_stride)
    assert encoder.n_classes() == 45 and ctc_score.BLANK == 0


def test_a_chunk_never_reads_a_later_chunk(cfg, net) -> None:
    x = torch.randn(1, encoder.n_dims(cfg), 8 * cfg["chunk_hops"])
    assert worst_prefix_gap(net, x, cfg["chunk_hops"]) < 1e-4
    later = x.clone()
    later[..., 4 * cfg["chunk_hops"] :] += 5.0
    frames = 4 * cfg["chunk_hops"] // net.front.hop_stride
    with torch.no_grad():
        assert torch.equal(net(x)[..., :frames], net(later)[..., :frames])


def test_a_front_that_pads_the_future_fails_the_same_check(cfg, net) -> None:
    ahead = copy.deepcopy(net)
    for conv in ahead.front.convs:
        conv.padding = (ahead.front.past_hops // 2, conv.padding[1])
    ahead.front.past_hops = 0
    x = torch.randn(1, encoder.n_dims(cfg), 8 * cfg["chunk_hops"])
    assert worst_prefix_gap(ahead, x, cfg["chunk_hops"]) > 1e-3


def test_build_refuses_a_chunk_the_stacks_cannot_align(cfg) -> None:
    bad = copy.deepcopy(cfg)
    bad["chunk_hops"] = 12
    with pytest.raises(ValueError, match="multiple"):
        encoder.build(bad)


MULTINET7_RNNT_PARAMS = 580_000  # ADR-0013: its predictor and joiner, over 496 classes


def test_the_transducer_is_multinet7s_predictor_and_joiner_on_our_classes(cfg, net, multinet7) -> None:
    t, width = net.transducer, cfg["rnnt"]["width"]
    assert t.predictor.embed.weight.shape == (encoder.n_classes() + 1, width) and t.predictor.mix.kernel_size == (2,)
    assert t.joiner.frame_proj.in_features == cfg["model"]["width"] and t.joiner.out.out_features == encoder.n_classes()
    multinet7_rows = (496 - encoder.n_classes()) * (2 * width + 1)  # embedding and output rows of its extra classes
    assert (
        abs(trainable(multinet7.transducer) - width + multinet7_rows - MULTINET7_RNNT_PARAMS) / MULTINET7_RNNT_PARAMS
        < 0.01
    )


def test_a_prefix_never_reads_a_later_unit_and_starts_as_greedy_decoding_does(net) -> None:
    predictor = net.transducer.predictor
    units = torch.tensor([[ctc_score.BLANK, 3, 7, 9]])
    later = units.clone()
    later[0, 3] = 20
    with torch.no_grad():
        assert torch.equal(predictor(units)[:, :3], predictor(later)[:, :3])
        first = predictor(torch.tensor([[ctc_score.BLANK]]))[:, 0]
        assert torch.equal(first, predictor(torch.tensor([[predictor.pad, ctc_score.BLANK]]))[:, -1])


def lookahead_cfg(cfg: dict, frames: int) -> dict:
    ahead = copy.deepcopy(cfg)
    ahead["model"]["lookahead_frames"] = frames
    return ahead


def test_a_net_given_a_lookahead_starts_as_the_net_without_one(cfg, net) -> None:
    ahead = encoder.build(lookahead_cfg(cfg, 12)).eval()
    fit = ahead.load_state_dict(net.state_dict(), strict=False)
    assert fit.missing_keys == ["lookahead.conv.weight"] and not fit.unexpected_keys
    x = torch.randn(1, encoder.n_dims(cfg), 8 * cfg["chunk_hops"])
    with torch.no_grad():
        assert torch.equal(ahead(x), net(x))


def test_the_lookahead_reads_its_frames_ahead_and_none_further() -> None:
    torch.manual_seed(2)
    ahead = encoder.Lookahead(4, 3)
    torch.nn.init.normal_(ahead.conv.weight)
    x = torch.randn(1, 4, 20)
    near, far = x.clone(), x.clone()
    near[..., 10 + 3] += 1.0
    far[..., 10 + 4] += 1.0
    with torch.no_grad():
        assert not torch.equal(ahead(near)[..., 10], ahead(x)[..., 10])
        assert torch.equal(ahead(far)[..., : 10 + 1], ahead(x)[..., : 10 + 1])


def test_a_causal_convolution_with_the_lookahead_weights_gives_its_frames_that_many_late() -> None:
    torch.manual_seed(3)
    ahead = encoder.Lookahead(4, 3)
    torch.nn.init.normal_(ahead.conv.weight)
    late = encoder.CausalConv(4, 4, 4, groups=4, bias=False)
    late.conv.weight.data.copy_(ahead.conv.weight.data)
    x = torch.randn(1, 4, 20)
    with torch.no_grad():
        torch.testing.assert_close(late(x)[..., 3:], ahead(x)[..., :-3])


def test_the_encoder_under_a_lookahead_still_never_reads_a_later_chunk(cfg) -> None:
    torch.manual_seed(1)
    ahead = encoder.build(lookahead_cfg(cfg, 12)).eval()
    torch.nn.init.normal_(ahead.lookahead.conv.weight)
    x = torch.randn(1, encoder.n_dims(cfg), 8 * cfg["chunk_hops"])
    later = x.clone()
    later[..., 4 * cfg["chunk_hops"] :] += 5.0
    frames = 4 * cfg["chunk_hops"] // ahead.front.hop_stride
    with torch.no_grad():
        assert torch.equal(ahead.encode(x)[..., :frames], ahead.encode(later)[..., :frames])
        assert not torch.equal(ahead(x)[..., :frames], ahead(later)[..., :frames])


def model_cfg(cfg: dict, **model) -> dict:
    changed = copy.deepcopy(cfg)
    changed["model"] |= model
    return changed


def test_a_net_with_pitch_in_every_layer_starts_as_the_net_without_it(cfg, net) -> None:
    pitched = encoder.build(model_cfg(cfg, pitch_every_layer=True)).eval()
    fit = pitched.load_state_dict(net.state_dict(), strict=False)
    assert fit.missing_keys and all(k.endswith(("pitch.weight", "pitch.bias")) for k in fit.missing_keys)
    assert not fit.unexpected_keys
    x = torch.randn(1, encoder.n_dims(cfg), 8 * cfg["chunk_hops"])
    with torch.no_grad():
        assert torch.equal(pitched(x), net(x))


def test_the_fronts_weights_start_as_many_times_their_usual_size_as_asked(cfg) -> None:
    starts = [3.0, 5.0, 5.0, 2.0]
    torch.manual_seed(5)
    usual = encoder.build(cfg)
    torch.manual_seed(5)
    started = encoder.build(model_cfg(cfg, front_init=starts))
    parts = [[*net.front.convs, net.front.proj] for net in (usual, started)]
    for before, after, start in zip(*parts, starts, strict=True):
        torch.testing.assert_close(after.weight, start * before.weight)
        assert torch.equal(after.bias, before.bias)
    assert torch.equal(started.head.weight, usual.head.weight)
    with pytest.raises(ValueError, match="zip"):
        encoder.build(model_cfg(cfg, front_init=starts[:3]))


def test_the_pitch_of_every_layer_starts_at_its_share_where_scaled_adam_can_move_it(cfg) -> None:
    def grown(start: float) -> float:
        torch.manual_seed(5)
        pitch = encoder.build(model_cfg(cfg, pitch_every_layer=True, pitch_init=start)).stacks[0].layers[0].pitch
        optimiser = ScaledAdam(pitch.parameters(), lr=0.01)
        for _ in range(300):
            optimiser.zero_grad()
            pitch(torch.ones(1, 3, 4)).sub(1.0).square().mean().backward()
            optimiser.step()
        return float(pitch(torch.ones(1, 3, 4)).mean())

    usual = 1 / 3  # PyTorch's, for a projection of three dims
    first = encoder.build(model_cfg(cfg, pitch_every_layer=True, pitch_init=0.05)).stacks[0].layers[0].pitch
    assert float(first.weight.detach().square().mean().sqrt()) == pytest.approx(0.05 * usual, rel=0.1)
    assert grown(0.05) > 0.5 and grown(0.0) < 0.01


def test_pitch_in_every_layer_and_attention_never_read_a_later_chunk(cfg) -> None:
    for changed in (model_cfg(cfg, pitch_every_layer=True), model_cfg(cfg, mixer="attention")):
        torch.manual_seed(4)
        variant = encoder.build(changed).eval()
        for name, p in variant.named_parameters():
            if name.endswith(("pitch.weight", "distance_bias")):
                torch.nn.init.normal_(p)
        x = torch.randn(1, encoder.n_dims(cfg), 8 * cfg["chunk_hops"])
        assert worst_prefix_gap(variant, x, cfg["chunk_hops"]) < 1e-4
        later = x.clone()
        later[..., 4 * cfg["chunk_hops"] :] += 5.0
        frames = 4 * cfg["chunk_hops"] // variant.front.hop_stride
        with torch.no_grad():
            assert torch.equal(variant(x)[..., :frames], variant(later)[..., :frames])


def test_the_attention_reads_its_context_of_past_frames_and_none_further() -> None:
    torch.manual_seed(5)
    attention = encoder.CausalAttention(8, 2, 4).eval()
    torch.nn.init.normal_(attention.distance_bias)
    x = torch.randn(1, 8, 20)
    with torch.no_grad():
        base = attention(x)[..., 10]
        for frame, reads in ((11, False), (10 - 4, False), (10 - 3, True), (10, True)):
            moved = x.clone()
            moved[..., frame] += 1.0
            assert torch.equal(attention(moved)[..., 10], base) is not reads


def test_negative_control_attention_without_its_mask_reads_a_later_chunk(cfg) -> None:
    class Unmasked(encoder.CausalAttention):
        def forward(self, x):
            batch, width, frames = x.shape
            q, k, v = self.qkv(x).reshape(batch, 3, self.heads, width // self.heads, frames).unbind(1)
            weights = torch.einsum("bhdi,bhdj->bhij", q, k).softmax(-1)
            return self.proj(torch.einsum("bhij,bhdj->bhdi", weights, v).reshape(batch, width, frames))

    torch.manual_seed(4)
    leaky = encoder.build(model_cfg(cfg, mixer="attention")).eval()
    for stack in leaky.stacks:
        for layer in stack.layers:
            plain = Unmasked(cfg["model"]["width"], layer.mixer.heads, layer.mixer.context)
            plain.load_state_dict(layer.mixer.state_dict())
            layer.mixer = plain
    x = torch.randn(1, encoder.n_dims(cfg), 8 * cfg["chunk_hops"])
    assert worst_prefix_gap(leaky, x, cfg["chunk_hops"]) > 1e-3


ZIPFORMER = ctc.configured(["recipe=zipformer"])["model"]


def test_swoosh_is_the_curve_zipformer_gives() -> None:
    x = torch.linspace(-8, 8, 101, dtype=torch.float64)
    left, right = (
        torch.log1p(torch.exp(x - 4)) - 0.08 * x - 0.035,
        torch.log1p(torch.exp(x - 1)) - 0.08 * x - 0.313261687,
    )
    torch.testing.assert_close(encoder.swoosh(x, "l"), left)
    torch.testing.assert_close(encoder.swoosh(x, "r"), right)


def test_bias_norm_divides_by_the_size_of_what_is_left_of_its_bias() -> None:
    torch.manual_seed(5)
    norm, x = encoder.BiasNorm(6, 0.0), torch.randn(2, 6, 9)
    with torch.no_grad():
        norm.bias.copy_(torch.tensor([3.0, 0, 0, -1, 0, 0.5]))
        norm.log_scale.fill_(0.4)
        rms = (x - norm.bias[:, None]).pow(2).mean(1, keepdim=True).sqrt()
        torch.testing.assert_close(norm(x), x / rms * torch.exp(torch.tensor(0.4)))
        before, share = norm(x), torch.linspace(0.2, 1, 6)
        norm.fold(share)
        torch.testing.assert_close(norm(x), before * share[:, None])


def test_a_quiet_frame_stays_quiet_through_bias_norm_and_not_through_the_rms_norm() -> None:
    torch.manual_seed(6)
    biased, plain, loud = encoder.BiasNorm(16, 1e-9), encoder.ScalarRmsNorm(16, 1e-9), torch.randn(1, 16, 1)
    with torch.no_grad():
        biased.bias.fill_(2.0)
        sizes = [[norm(k * loud).pow(2).mean().sqrt().item() for k in (0.1, 1.0)] for norm in (biased, plain)]
    assert sizes[0][0] < 0.3 * sizes[0][1]
    assert sizes[1][0] == pytest.approx(sizes[1][1], rel=1e-3)


def test_the_zipformer_net_never_reads_a_later_chunk_and_blends_by_channel(cfg) -> None:
    cfg["model"] |= ZIPFORMER
    torch.manual_seed(2)
    net = encoder.build(cfg).eval()
    x = torch.randn(1, encoder.n_dims(cfg), 4 * cfg["chunk_hops"])
    assert worst_prefix_gap(net, x, cfg["chunk_hops"]) < 1e-5
    blends = encoder.blends(net)
    assert len(blends) == len(net.stacks) + 2 * sum(len(s.layers) for s in net.stacks)
    assert all(b.shape == (cfg["model"]["width"],) and bool((b == 0.9).all()) for b in blends)


def test_a_frame_reads_ahead_to_the_end_of_its_chunk_and_no_further() -> None:
    torch.manual_seed(3)
    ahead, x = encoder.ChunkAhead(3, 4), torch.randn(2, 3, 12)
    with torch.no_grad():
        ahead.places.normal_()
        got, want = ahead(x), torch.zeros_like(x)
        for k in range(12):
            left = x[:, :, k : (k // 4 + 1) * 4]
            summed = (left * ahead.conv.weight[:, 0, : left.shape[2]]).sum(2) + ahead.conv.bias
            want[:, :, k] = summed * (1 + ahead.places[:, k % 4])
    torch.testing.assert_close(got, want)


def test_a_net_that_reads_ahead_in_a_chunk_pads_to_whole_chunks_and_sees_the_frames_after_each(cfg) -> None:
    plain = encoder.build(cfg)
    cfg["model"]["chunk_lookahead"] = True
    torch.manual_seed(2)
    net = encoder.build(cfg).eval()
    assert plain.chunk_multiple < cfg["chunk_hops"] == net.chunk_multiple
    frames = [layer.conv1.depthwise.ahead.frames for stack in net.stacks for layer in stack.layers]
    assert frames == [8 // stack.rate for stack in net.stacks for _ in stack.layers]
    x = torch.randn(1, encoder.n_dims(cfg), 2 * cfg["chunk_hops"])
    later = x.clone()
    later[..., cfg["chunk_hops"] - 2 : cfg["chunk_hops"]] += 1.0
    with torch.no_grad():
        moved = (net(later) - net(x)).abs().amax((0, 1))
    assert float(moved[0]) > 1e-3


def test_a_layers_stream_blends_back_into_its_input_midway(cfg) -> None:
    """With a share of zero the blocks ahead of the middle are passed by; with one the layer is as without it."""
    cfg["model"]["mid_bypass"] = True
    torch.manual_seed(5)
    layer, x = encoder.layer(cfg, 9).eval(), torch.randn(1, cfg["model"]["width"], 12)
    with torch.no_grad():
        layer.mid_bypass.fill_(1.0)
        whole = layer.inner(x)[1]
        layer.mid_bypass.fill_(0.0)
        y = x + layer.conv2(x)
        torch.testing.assert_close(layer.inner(x)[1], layer.norm(y + layer.ff3(y)))
        layer.mid_bypass = None
        torch.testing.assert_close(layer.inner(x)[1], whole)


def test_a_run_of_frames_weighs_alike_until_its_weights_learn_another_sum(cfg) -> None:
    cfg["model"] |= ZIPFORMER
    net = encoder.build(cfg)
    assert [None if s.weighed is None else len(s.weighed.weights) for s in net.stacks] == [None, 2, 4, 2]
    weighed, x = encoder.WeighedRuns(5, 4), torch.randn(2, 5, 12)
    with torch.no_grad():
        torch.testing.assert_close(weighed(x), encoder.downsample(x, 4))
        weighed.weights.copy_(torch.tensor([0.0, 0.0, 0.0, 50.0]))
        torch.testing.assert_close(weighed(x), x[:, :, 3::4])


def test_every_block_adds_back_little_at_the_start(cfg) -> None:
    nets = []
    for share in (1.0, 0.1):
        cfg["model"]["residual_init"] = share
        torch.manual_seed(4)
        nets.append(encoder.build(cfg))
    for usual, small in zip(*((layer for s in net.stacks for layer in s.layers) for net in nets), strict=True):
        for a, b in zip(usual.added_back(), small.added_back(), strict=True):
            torch.testing.assert_close(b.weight, a.weight * 0.1)
        assert torch.equal(usual.ff1.up.weight, small.ff1.up.weight)


def test_the_least_share_falls_in_a_line_and_a_scalar_blend_has_none(cfg) -> None:
    assert encoder.blend_floor(cfg, 100) is None
    cfg["model"] |= ZIPFORMER | {"blend_floor": {"start": 0.9, "end": 0.2, "steps": 100}}
    assert [round(encoder.blend_floor(cfg, k), 3) for k in (0, 50, 100, 900)] == [0.9, 0.55, 0.2, 0.2]


@pytest.mark.parametrize("key", ["activation", "norm", "blend", "downsampling"])
def test_a_config_without_zipformers_keys_builds_todays_net_and_an_unknown_one_is_refused(cfg, key: str) -> None:
    older = copy.deepcopy(cfg)
    del older["model"][key]
    nets = []
    for one in (older, cfg):
        torch.manual_seed(4)
        nets.append(encoder.build(one).state_dict())
    assert nets[0].keys() == nets[1].keys() and all(torch.equal(v, nets[1][k]) for k, v in nets[0].items())
    cfg["model"][key] = "relu"
    with pytest.raises(ValueError, match=f"model.{key}"):
        encoder.build(cfg)


def test_build_refuses_an_unknown_mixer(cfg) -> None:
    with pytest.raises(ValueError, match="mean, attention and zipformer"):
        encoder.build(model_cfg(cfg, mixer="pool"))


def test_the_recipes_net_reads_a_normed_front_and_starts_its_blocks_at_the_authors_sizes() -> None:
    """The first layer reads the stream at the size every other does, and an attention starts as even there as in the
    layers above; without the norm its scores would be near nothing."""
    cfg = ctc.configured(["recipe=zipformer"]) | {"rnnt": None}
    torch.manual_seed(2)
    plain = cfg | {"model": cfg["model"] | {"front_norm": False, "front_init": None}}
    net, plain = encoder.build(cfg), encoder.build(plain)
    x = torch.randn(2, encoder.n_dims(cfg), 2 * cfg["chunk_hops"])
    with torch.no_grad():
        normed, raw = net.front(x), plain.front(x)
    assert 2.5 < float(normed.square().mean().sqrt()) < 3.0 and float(raw.square().mean().sqrt()) < 0.6
    layer = net.stacks[0].layers[0]
    for end, share in ((layer.ff1.down, 0.1), (layer.conv1.out, 0.05), (layer.mixer.first.proj, 0.05)):
        assert float(end.weight.std()) == pytest.approx(share / (3 * end.in_channels) ** 0.5, rel=0.1)
