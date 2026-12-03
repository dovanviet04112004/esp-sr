"""The ctc net of command (KEHOACH 3.12, ADR-0013): MultiNet7's encoder frame over log-mel and pitch, CTC logits out.

Convolutions pad the past only; pools and repeats stay inside a chunk whose hops are a multiple of chunk_multiple, so
the outputs of a chunk never read a later chunk and esp-dl streams the net a chunk at a time, a StreamingCache ahead
of each convolution (srpipe.compress.quant.ptq_espdl). The one exception is the lookahead ahead of the CTC head, which
reads frames ahead and so streams as a causal convolution whose output comes that many frames late.
"""

from __future__ import annotations

import math
from collections.abc import Iterator
from contextlib import contextmanager

import torch
from torch import Tensor, nn
from torch.nn import functional

from srpipe.core.config import device_of
from srpipe.dsp.spec import pitch
from srpipe.generated import grid
from srpipe.tasks.command.ctc.postproc.ctc_score import n_classes
from srpipe.tasks.command.rnnt.model import transducer


class CausalConv(nn.Module):
    """Conv1d over (batch, channels, frames) that pads kernel - 1 frames of the past and none of the future."""

    def __init__(self, c_in: int, c_out: int, kernel: int, groups: int = 1, bias: bool = True) -> None:
        super().__init__()
        self.past_frames = kernel - 1
        self.conv = nn.Conv1d(c_in, c_out, kernel, groups=groups, bias=bias)

    def forward(self, x: Tensor) -> Tensor:
        # ONNX simplification folds this pad into the convolution's leading pads, which ESP-PPQ turns into a cache.
        return self.conv(functional.pad(x, (self.past_frames, 0)))


class FeedForward(nn.Module):
    """width to ff_width and back, Swish between."""

    def __init__(self, width: int, ff_width: int) -> None:
        super().__init__()
        self.up = nn.Conv1d(width, ff_width, 1)
        self.down = nn.Conv1d(ff_width, width, 1)

    def forward(self, x: Tensor) -> Tensor:
        return self.down(functional.silu(self.up(x)))


class LiGlu(nn.Module):
    """MultiNet7's gated convolution: filter times sigmoid(gate) from one projection, then a causal depthwise
    convolution and a projection."""

    def __init__(self, width: int, kernel: int) -> None:
        super().__init__()
        self.gate_filter = nn.Conv1d(width, 2 * width, 1)
        self.depthwise = CausalConv(width, width, kernel, groups=width)
        self.out = nn.Conv1d(width, width, 1)

    def forward(self, x: Tensor) -> Tensor:
        gate, filtered = self.gate_filter(x).chunk(2, dim=1)
        return self.out(functional.silu(self.depthwise(filtered * torch.sigmoid(gate))))


class Mixer(nn.Module):
    """The mean of the last frames frames, projected: the stand-in for self-attention that MultiNet7 calls pool."""

    def __init__(self, width: int, frames: int) -> None:
        super().__init__()
        self.mean = CausalConv(width, width, frames, groups=width, bias=False)
        nn.init.constant_(self.mean.conv.weight, 1.0 / frames)
        self.mean.conv.weight.requires_grad_(False)
        self.proj = nn.Conv1d(width, width, 1)

    def forward(self, x: Tensor) -> Tensor:
        return self.proj(self.mean(x))


class CausalAttention(nn.Module):
    """Multi-head self-attention of each frame over itself and the context - 1 frames before it, one learned bias a head
    and a distance, projected: the mixer of model.mixer attention (KEHOACH 3.12)."""

    def __init__(self, width: int, heads: int, context: int) -> None:
        super().__init__()
        if width % heads:
            raise ValueError(f"width {width} does not split into {heads} heads")
        self.heads, self.context = heads, context
        self.qkv = nn.Conv1d(width, 3 * width, 1)
        self.distance_bias = nn.Parameter(torch.zeros(heads, context))
        self.proj = nn.Conv1d(width, width, 1)

    def forward(self, x: Tensor) -> Tensor:
        batch, width, frames = x.shape
        depth = width // self.heads
        q, k, v = self.qkv(x).reshape(batch, 3, self.heads, depth, frames).unbind(1)
        scores = torch.einsum("bhdi,bhdj->bhij", q, k) / math.sqrt(depth)
        at = torch.arange(frames, device=x.device)
        distance = at[:, None] - at[None, :]
        scores = scores + self.distance_bias[:, distance.clamp(0, self.context - 1)]
        scores = scores.masked_fill((distance < 0) | (distance >= self.context), float("-inf"))
        mixed = torch.einsum("bhij,bhdj->bhdi", scores.softmax(-1), v)
        return self.proj(mixed.reshape(batch, width, frames))


class ScalarRmsNorm(nn.Module):
    """x over its root mean square across channels, times one learned scale, as MultiNet7 keeps one number a layer."""

    def __init__(self, width: int, eps: float) -> None:
        super().__init__()
        self.width = width
        self.eps = eps
        self.scale = nn.Parameter(torch.ones(1))

    def forward(self, x: Tensor) -> Tensor:
        # Channels last, the scale spread over them: the form ESP-PPQ fuses into esp-dl's float RMSNormalization.
        t = x.transpose(1, 2)
        t = t / torch.sqrt(t.pow(2).mean(dim=-1, keepdim=True) + self.eps) * self.scale.expand(self.width)
        return t.transpose(1, 2)


class Layer(nn.Module):
    """Three feedforwards, the mixer and two LiGLU blocks, each added back, a norm, then a bypass to the input; with
    n_pitch, the pitch dims at the layer's frame rate projected and added to its input first, the projection zero at
    the start so the layer begins as it would without them."""

    def __init__(
        self, width: int, ff_width: int, kernel: int, mixer: nn.Module, eps: float, bypass: float, n_pitch: int = 0
    ) -> None:
        super().__init__()
        self.ff1, self.ff2, self.ff3 = (FeedForward(width, ff_width) for _ in range(3))
        self.mixer = mixer
        self.conv1, self.conv2 = LiGlu(width, kernel), LiGlu(width, kernel)
        self.norm = ScalarRmsNorm(width, eps)
        self.bypass = nn.Parameter(torch.full((1,), bypass))
        self.pitch = nn.Conv1d(n_pitch, width, 1) if n_pitch else None
        if self.pitch is not None:
            nn.init.zeros_(self.pitch.weight)
            nn.init.zeros_(self.pitch.bias)

    def forward(self, x: Tensor, pitched: Tensor | None = None) -> Tensor:
        x, y = self.inner(x, pitched)
        return x + (y - x) * self.bypass

    def inner(self, x: Tensor, pitched: Tensor | None = None) -> tuple[Tensor, Tensor]:
        """The input with the pitch added, and the normed output the bypass blends into it."""
        if self.pitch is not None:
            x = x + self.pitch(pitched)
        y = x + self.ff1(x)
        y = y + self.mixer(y)
        y = y + self.conv1(y)
        y = y + self.ff2(y)
        y = y + self.conv2(y)
        return x, self.norm(y + self.ff3(y))


def downsample(x: Tensor, rate: int) -> Tensor:
    """The mean of each run of rate frames, runs aligned to the chunk."""
    return functional.avg_pool1d(x, rate, rate) if rate > 1 else x


def upsample(x: Tensor, rate: int) -> Tensor:
    """Each frame repeated rate times."""
    if rate == 1:
        return x
    return torch.cat([x.unsqueeze(-1)] * rate, dim=-1).reshape(x.shape[0], x.shape[1], -1)


class Stack(nn.Module):
    """Layers run at 1 / rate of the base frame rate, their output repeated back and blended into the input."""

    def __init__(self, rate: int, layers: list[Layer], combine: float) -> None:
        super().__init__()
        self.rate = rate
        self.layers = nn.Sequential(*layers)
        self.combine = nn.Parameter(torch.full((1,), combine))

    def forward(self, x: Tensor, pitched: Tensor | None = None) -> Tensor:
        return x + (self.inner(x, pitched) - x) * self.combine

    def inner(self, x: Tensor, pitched: Tensor | None = None) -> Tensor:
        """The layers' output repeated back to the input's frame rate, which the combine blends into it."""
        y = downsample(x, self.rate)
        slow_pitch = None if pitched is None else downsample(pitched, self.rate)
        for layer in self.layers:
            y = layer(y, slow_pitch)
        return upsample(y, self.rate)


class Front(nn.Module):
    """Features (batch, n_mel + n_pitch, hops) to (batch, width, hops / hop_stride): conv2d over (hops, bands) of the
    mel part, pitch averaged to the same rate, both projected."""

    def __init__(
        self, n_mel: int, n_pitch: int, channels: list[int], kernel: list[int], hop_strides: list[int],
        band_strides: list[int], width: int,
    ) -> None:  # fmt: skip
        super().__init__()
        self.n_mel = n_mel
        self.past_hops = kernel[0] - 1
        self.hop_stride = math.prod(hop_strides)
        band_pad = kernel[1] // 2
        convs, c_in, bands = [], 1, n_mel
        for c_out, hop_stride, band_stride in zip(channels, hop_strides, band_strides, strict=True):
            convs.append(nn.Conv2d(c_in, c_out, tuple(kernel), (hop_stride, band_stride), padding=(0, band_pad)))
            c_in, bands = c_out, (bands + 2 * band_pad - kernel[1]) // band_stride + 1
        self.convs = nn.ModuleList(convs)
        self.bands_out = bands
        self.proj = nn.Conv1d(c_in * bands + n_pitch, width, 1)

    def forward(self, x: Tensor) -> Tensor:
        mel = x[:, : self.n_mel].transpose(1, 2).unsqueeze(1)
        for conv in self.convs:
            mel = functional.silu(conv(functional.pad(mel, (0, 0, self.past_hops, 0))))
        mel = mel.permute(0, 1, 3, 2).reshape(mel.shape[0], mel.shape[1] * self.bands_out, -1)
        return self.proj(torch.cat([mel, self.pitched(x)], dim=1))

    def pitched(self, x: Tensor) -> Tensor:
        """The pitch dims of features x averaged to the encoder's frame rate, (batch, n_pitch, hops / hop_stride)."""
        return functional.avg_pool1d(x[:, self.n_mel :], self.hop_stride, self.hop_stride)


class Lookahead(nn.Module):
    """A depthwise convolution over each frame and the frames after it, DeepSpeech2's row convolution (KEHOACH 3.12);
    it starts as the identity, so a net it joins gives what it gave before."""

    def __init__(self, width: int, frames: int) -> None:
        super().__init__()
        self.frames = frames
        self.conv = nn.Conv1d(width, width, frames + 1, groups=width, bias=False)
        with torch.no_grad():
            self.conv.weight.zero_()
            self.conv.weight[:, 0, 0] = 1.0

    def forward(self, x: Tensor) -> Tensor:
        return self.conv(functional.pad(x, (0, self.frames)))


class CtcNet(nn.Module):
    """Features (batch, n_mel + n_pitch, hops) to CTC logits (batch, n_classes, hops / hop_stride); with a transducer,
    also the predictor and joiner the rnnt track decodes the same frames with (ADR-0016); with lookahead frames, the
    CTC head reads that many encoder frames ahead; with pitch_every_layer, every layer also reads the pitch dims."""

    def __init__(
        self,
        front: Front,
        stacks: list[Stack],
        width: int,
        classes: int,
        rnnt: transducer.Transducer | None = None,
        lookahead_frames: int = 0,
        pitch_every_layer: bool = False,
    ) -> None:
        super().__init__()
        self.front = front
        self.pitch_every_layer = pitch_every_layer
        self.stacks = nn.Sequential(*stacks)
        self.lookahead_frames = lookahead_frames
        self.lookahead = Lookahead(width, lookahead_frames) if lookahead_frames else None
        self.head = nn.Conv1d(width, classes, 1)
        self.transducer = rnnt
        self.chunk_multiple = front.hop_stride * max(s.rate for s in stacks)

    def encode(self, x: Tensor) -> Tensor:
        """The frames every head reads, (batch, width, hops / hop_stride)."""
        encoded = self.front(x)
        pitched = self.front.pitched(x) if self.pitch_every_layer else None
        for stack in self.stacks:
            encoded = stack(encoded, pitched)
        return encoded

    def logits(self, encoded: Tensor) -> Tensor:
        """The CTC head's logits of encoder frames, through the lookahead when the net has one."""
        return self.head(encoded if self.lookahead is None else self.lookahead(encoded))

    def forward(self, x: Tensor) -> Tensor:
        return self.logits(self.encode(x))


def frame_mean_square(x: Tensor) -> Tensor:
    """The mean square across channels of each frame of (batch, channels, frames): (batch, frames)."""
    return x.pow(2).mean(dim=1)


@contextmanager
def streams_kept(net: CtcNet) -> Iterator[list[list[Tensor]]]:
    """Inside, each forward appends to list k the frame_mean_square of layer k's stream after each of its blocks, layers
    counted through the stacks: the block's input plus its output, as Layer.forward adds each block to what it read."""
    layers = [layer for stack in net.stacks for layer in stack.layers]
    kept: list[list[Tensor]] = [[] for _ in layers]
    hooks = [
        block.register_forward_hook(lambda _block, given, out, k=k: kept[k].append(frame_mean_square(given[0] + out)))
        for k, layer in enumerate(layers)
        for block in (layer.ff1, layer.mixer, layer.conv1, layer.ff2, layer.conv2, layer.ff3)
    ]
    try:
        yield kept
    finally:
        for hook in hooks:
            hook.remove()


def layer_rates(net: CtcNet) -> list[int]:
    """Base frames a frame of each layer spans, layers counted through the stacks as streams_kept counts them."""
    return [stack.rate for stack in net.stacks for _ in stack.layers]


def n_dims(cfg: dict) -> int:
    """Features a hop: the mel bands of the feature config, then pitch's."""
    return device_of(cfg)["features"]["n_bands"] + pitch.N_FEATURES


def frame_s(cfg: dict) -> float:
    """Seconds an encoder frame spans at rate 1: the grid's hop times the front's hop strides."""
    return grid.HOP_SAMPLES / grid.SAMPLE_RATE_HZ * math.prod(cfg["model"]["front"]["hop_strides"])


def mixer_of(cfg: dict, rate: int) -> nn.Module:
    """The mixer model.mixer names for a stack of rate: the causal mean by default, or attention over the frames
    model.attention.context_s spans at that rate."""
    m = cfg["model"]
    kind = m.get("mixer", "mean")
    if kind == "mean":
        return Mixer(m["width"], m["mixer_frames"])
    if kind == "attention":
        spec = m["attention"]
        return CausalAttention(m["width"], spec["heads"], max(1, round(spec["context_s"] / (frame_s(cfg) * rate))))
    raise ValueError(f"model.mixer {kind}: the ctc net knows mean and attention")


def layer(cfg: dict, kernel: int, rate: int = 1) -> Layer:
    """One encoder layer of the model section with the given depthwise kernel, in a stack of rate."""
    m = cfg["model"]
    n_pitch = pitch.N_FEATURES if m.get("pitch_every_layer") else 0
    return Layer(m["width"], m["ff_width"], kernel, mixer_of(cfg, rate), m["norm_eps"], m["bypass_init"], n_pitch)


def build(cfg: dict) -> CtcNet:
    """The net of the model section of command_ctc.yaml, with the rnnt section's transducer when there is one; refuse a
    chunk the stacks cannot keep aligned."""
    m, f = cfg["model"], cfg["model"]["front"]
    n_mel = n_dims(cfg) - pitch.N_FEATURES
    front = Front(n_mel, pitch.N_FEATURES, f["channels"], f["kernel"], f["hop_strides"], f["band_strides"], m["width"])
    stacks = [
        Stack(s["rate"], [layer(cfg, s["kernel"], s["rate"]) for _ in range(s["layers"])], m["bypass_init"])
        for s in m["stacks"]
    ]
    r = cfg.get("rnnt")
    rnnt = transducer.Transducer(m["width"], n_classes(), r["width"], r["context"]) if r else None
    lookahead = m.get("lookahead_frames", 0)
    net = CtcNet(front, stacks, m["width"], n_classes(), rnnt, lookahead, bool(m.get("pitch_every_layer")))
    if cfg["chunk_hops"] % net.chunk_multiple:
        raise ValueError(f"chunk_hops {cfg['chunk_hops']} is not a multiple of {net.chunk_multiple}")
    return net
