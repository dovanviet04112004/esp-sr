"""The ctc net of command (KEHOACH 3.12, ADR-0013): MultiNet7's encoder frame over log-mel and pitch, CTC logits out.

Convolutions pad the past only; pools, repeats and whatever reads ahead stay inside a chunk, whose hops are a multiple
of chunk_multiple, so a chunk's outputs never read a later one and esp-dl streams the net a chunk at a time, a cache
ahead of what reads the past (srpipe.compress.quant.export_espdl). The one exception, the lookahead ahead of the CTC
head, streams as a causal convolution whose output comes that many frames late."""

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
from srpipe.tasks.command.ctc.model.attention import NonLinearAttention, SelfAttention, SharedAttention
from srpipe.tasks.command.ctc.postproc.ctc_score import n_classes
from srpipe.tasks.command.rnnt.model import transducer

# Zipformer's two activations, log(1 + exp(x - shift)) - SWOOSH_SLOPE x - drop, as it sets them (KEHOACH 3.12).
SWOOSH_SLOPE = 0.08
SWOOSH = {"l": (4.0, 0.035), "r": (1.0, 0.313261687)}
ACTIVATIONS = ("swish", "swoosh")
BIAS_NORM_STD = 1e-4  # a BiasNorm's bias at the start
BIAS_NORM_LOG_SCALE = (-1.5, 1.5)  # and what its log scale is held within
BLENDS = ("scalar", "channel")
DOWNSAMPLES = ("mean", "learnt")
READS_WEIGHTS = (NonLinearAttention, SelfAttention)


def swoosh(x: Tensor, side: str) -> Tensor:
    """SwooshL for a unit that is mostly off, as in a feedforward, SwooshR after a convolution. Written so that
    esp_ppq_patches.fuse_swoosh finds it in the exported graph."""
    shift, drop = SWOOSH[side]
    return functional.softplus(x - shift) - x * SWOOSH_SLOPE - drop


def activated(x: Tensor, kind: str, side: str) -> Tensor:
    """x through the activation model.activation names."""
    return swoosh(x, side) if kind == "swoosh" else functional.silu(x)


def along_channels(share: Tensor) -> Tensor:
    """One number as it is, one a channel as a column a map (batch, channels, frames) multiplies by."""
    return share if share.numel() == 1 else share[:, None]


def blended(x: Tensor, y: Tensor, share: Tensor) -> Tensor:
    """x moved to y by share, one number or one a channel."""
    return x + (y - x) * along_channels(share)


def weighed_sum(x: Tensor, y: Tensor, share: Tensor) -> Tensor:
    """What blended gives, as two products and a sum: int8 rounds it less where no norm's scale can take share."""
    return x * along_channels(1 - share) + y * along_channels(share)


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
    """width to ff_width and back, the activation between."""

    def __init__(self, width: int, ff_width: int, activation: str = "swish") -> None:
        super().__init__()
        self.activation = activation
        self.up = nn.Conv1d(width, ff_width, 1)
        self.down = nn.Conv1d(ff_width, width, 1)

    def forward(self, x: Tensor) -> Tensor:
        return self.down(activated(self.up(x), self.activation, "l"))


class ChunkAhead(nn.Module):
    """What a convolution block adds of each frame and the frames after it in its chunk of frames, a depthwise
    convolution that the chunk's end cuts off, times one number a channel and place in the chunk: Zipformer's
    chunk-wise convolution, which waits for nothing as the chip runs a chunk once it has it whole (KEHOACH 3.12).
    Written so that esp_ppq_patches.chunk_convolutions finds it in the exported graph."""

    def __init__(self, width: int, frames: int) -> None:
        super().__init__()
        self.width, self.frames = width, frames
        self.conv = nn.Conv1d(width, width, frames, groups=width)
        self.places = nn.Parameter(torch.zeros(width, frames))

    def forward(self, x: Tensor) -> Tensor:
        chunks = x.reshape(x.shape[0], self.width, -1, self.frames).transpose(1, 2)
        ahead = functional.pad(chunks.reshape(-1, self.width, self.frames), (0, self.frames - 1))
        ahead = self.conv(ahead) * (1 + self.places)
        return ahead.reshape(x.shape[0], -1, self.width, self.frames).transpose(1, 2).reshape(x.shape)


class ChunkCausalConv(nn.Module):
    """A causal depthwise convolution and what ChunkAhead adds of the rest of the chunk."""

    def __init__(self, width: int, kernel: int, frames: int) -> None:
        super().__init__()
        self.causal, self.ahead = CausalConv(width, width, kernel, groups=width), ChunkAhead(width, frames)

    def forward(self, x: Tensor) -> Tensor:
        return self.causal(x) + self.ahead(x)


class LiGlu(nn.Module):
    """MultiNet7's gated convolution: filter times sigmoid(gate) from one projection, then a depthwise convolution,
    causal, or with chunk_frames reading ahead within a chunk of as many, and a projection."""

    def __init__(self, width: int, kernel: int, activation: str = "swish", chunk_frames: int = 0) -> None:
        super().__init__()
        self.activation = activation
        self.gate_filter = nn.Conv1d(width, 2 * width, 1)
        self.depthwise = (
            ChunkCausalConv(width, kernel, chunk_frames)
            if chunk_frames
            else CausalConv(width, width, kernel, groups=width)
        )
        self.out = nn.Conv1d(width, width, 1)

    def forward(self, x: Tensor) -> Tensor:
        gate, filtered = self.gate_filter(x).chunk(2, dim=1)
        return self.out(activated(self.depthwise(filtered * torch.sigmoid(gate)), self.activation, "r"))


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

    def fold(self, share: Tensor) -> None:
        """Multiply the output by share, one number or one a channel, within the scale."""
        self.scale = nn.Parameter(self.scale.detach() * share)


class BiasNorm(nn.Module):
    """Zipformer's norm: x over the root mean square across channels of x less a learned bias a channel, times the
    exponential of one learned number, so that a quiet frame stays quieter than a loud one (KEHOACH 3.12)."""

    def __init__(self, width: int, eps: float) -> None:
        super().__init__()
        self.width = width
        self.eps = eps
        self.bias = nn.Parameter(torch.empty(width).normal_(std=BIAS_NORM_STD))
        self.log_scale = nn.Parameter(torch.ones(1))
        self.scale: nn.Parameter | None = None

    def forward(self, x: Tensor) -> Tensor:
        t = x.transpose(1, 2)
        scale = self.log_scale.exp() if self.scale is None else self.scale
        t = t / torch.sqrt((t - self.bias).pow(2).mean(dim=-1, keepdim=True) + self.eps) * scale.expand(self.width)
        return t.transpose(1, 2)

    def fold(self, share: Tensor) -> None:
        """Multiply the output by share, one number or one a channel, within the scale."""
        self.scale = nn.Parameter((self.log_scale.exp() if self.scale is None else self.scale).detach() * share)


NORMS = {"rms": ScalarRmsNorm, "bias": BiasNorm}


class Layer(nn.Module):
    """Three feedforwards, the mixer and two LiGLU blocks, each added back, a norm, then a bypass to the input; with
    n_pitch, the pitch dims at the layer's frame rate projected and added to its input first, the projection starting
    at pitch_init of its usual size. bypass holds the share of the norm's output a layer starts with, as many numbers
    as share it: one, or one a channel; mid_bypass another ahead of the last mixing, of the stream. With chunk_frames,
    the frames of a chunk at the layer's rate, its convolutions read ahead within one."""

    def __init__(
        self,
        width: int,
        ff_width: int,
        kernel: int,
        mixer: nn.Module,
        eps: float,
        bypass: Tensor,
        n_pitch: int = 0,
        activation: str = "swish",
        norm: str = "rms",
        mid_bypass: bool = False,
        chunk_frames: int = 0,
        pitch_init: float = 0.0,
    ) -> None:
        super().__init__()
        self.ff1, self.ff2, self.ff3 = (FeedForward(width, ff_width, activation) for _ in range(3))
        self.mixer = mixer
        self.conv1, self.conv2 = (LiGlu(width, kernel, activation, chunk_frames) for _ in range(2))
        self.norm = NORMS[norm](width, eps)
        self.bypass = nn.Parameter(bypass.clone())
        self.mid_bypass = nn.Parameter(bypass.clone()) if mid_bypass else None
        self.pitch = nn.Conv1d(n_pitch, width, 1) if n_pitch else None
        if self.pitch is not None:
            with torch.no_grad():
                for p in self.pitch.parameters():
                    p.mul_(pitch_init)

    def blocks(self) -> list[nn.Module]:
        """What the stream passes, each block added back to what it read, in order."""
        if not isinstance(self.mixer, SharedAttention):
            return [self.ff1, self.mixer, self.conv1, self.ff2, self.conv2, self.ff3]
        shared = self.mixer
        return [self.ff1, shared.nonlinear, shared.first, self.conv1, self.ff2, shared.second, self.conv2, self.ff3]

    def added_back(self) -> list[nn.Conv1d]:
        """The last projection of each block, whose output the block adds to its input."""
        ends = {FeedForward: "down", LiGlu: "out"}
        return [getattr(block, ends.get(type(block), "proj")) for block in self.blocks()]

    def forward(self, x: Tensor, pitched: Tensor | None = None) -> Tensor:
        x, y = self.inner(x, pitched)
        return blended(x, y, self.bypass)

    def inner(self, x: Tensor, pitched: Tensor | None = None) -> tuple[Tensor, Tensor]:
        """The input with the pitch added, and the normed output the bypass blends into it."""
        if self.pitch is not None:
            x = x + self.pitch(pitched)
        weights = self.mixer.weights(x) if isinstance(self.mixer, SharedAttention) else None
        y = x
        for block in self.blocks():
            y = y + (block(y, weights) if isinstance(block, READS_WEIGHTS) else block(y))
            if block is self.ff2 and self.mid_bypass is not None:
                y = weighed_sum(x, y, self.mid_bypass)
        return x, self.norm(y)


def downsample(x: Tensor, rate: int) -> Tensor:
    """The mean of each run of rate frames, runs aligned to the chunk."""
    return functional.avg_pool1d(x, rate, rate) if rate > 1 else x


class WeighedRuns(nn.Module):
    """Each run of rate frames as their sum by the softmax of learnt weights, the mean at the start: Zipformer's
    downsampling, one depthwise convolution on the chip."""

    def __init__(self, width: int, rate: int) -> None:
        super().__init__()
        self.width, self.rate = width, rate
        self.weights = nn.Parameter(torch.zeros(rate))

    def forward(self, x: Tensor) -> Tensor:
        kernel = self.weights.softmax(0).expand(self.width, 1, self.rate)
        return functional.conv1d(x, kernel, stride=self.rate, groups=self.width)


def upsample(x: Tensor, rate: int) -> Tensor:
    """Each frame repeated rate times."""
    if rate == 1:
        return x
    return torch.cat([x.unsqueeze(-1)] * rate, dim=-1).reshape(x.shape[0], x.shape[1], -1)


class Stack(nn.Module):
    """Layers run at 1 / rate of the base frame rate, their output repeated back and blended into the input by combine,
    one number or one a channel; weighed gives the frames a run is read as on the way down, their mean without it."""

    def __init__(self, rate: int, layers: list[Layer], combine: Tensor, weighed: WeighedRuns | None = None) -> None:
        super().__init__()
        self.rate = rate
        self.layers = nn.Sequential(*layers)
        self.combine = nn.Parameter(combine.clone())
        self.weighed = weighed

    def forward(self, x: Tensor, pitched: Tensor | None = None) -> Tensor:
        return blended(x, self.inner(x, pitched), self.combine)

    def inner(self, x: Tensor, pitched: Tensor | None = None) -> Tensor:
        """The layers' output repeated back to the input's frame rate, which the combine blends into it."""
        y = downsample(x, self.rate) if self.weighed is None else self.weighed(x)
        slow_pitch = None if pitched is None else downsample(pitched, self.rate)
        for layer in self.layers:
            y = layer(y, slow_pitch)
        return upsample(y, self.rate)


class Front(nn.Module):
    """Features (batch, n_mel + n_pitch, hops) to (batch, width, hops / hop_stride): conv2d over (hops, bands) of the
    mel part, pitch averaged to the same rate, both projected, and normed when norm names one: Zipformer norms here, and
    an attention that reads the stream as it is needs it at that size from the start (KEHOACH 3.12)."""

    def __init__(
        self, n_mel: int, n_pitch: int, channels: list[int], kernel: list[int], hop_strides: list[int],
        band_strides: list[int], width: int, activation: str = "swish", norm: str | None = None, eps: float = 1e-5,
    ) -> None:  # fmt: skip
        super().__init__()
        self.activation = activation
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
        self.norm = NORMS[norm](width, eps) if norm else nn.Identity()

    def forward(self, x: Tensor) -> Tensor:
        mel = x[:, : self.n_mel].transpose(1, 2).unsqueeze(1)
        for conv in self.convs:
            mel = activated(conv(functional.pad(mel, (0, 0, self.past_hops, 0))), self.activation, "r")
        mel = mel.permute(0, 1, 3, 2).reshape(mel.shape[0], mel.shape[1] * self.bands_out, -1)
        return self.norm(self.proj(torch.cat([mel, self.pitched(x)], dim=1)))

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
        for block in layer.blocks()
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


def chunk_frames(cfg: dict, rate: int) -> int:
    """Frames a chunk holds in a stack of rate."""
    return cfg["chunk_hops"] // math.prod(cfg["model"]["front"]["hop_strides"]) // rate


def mixer_of(cfg: dict, rate: int) -> nn.Module:
    """The mixer model.mixer names for a stack of rate: the causal mean by default, attention over the frames
    model.attention.context_s spans at that rate, or Zipformer's, a layer's weights shared by three blocks."""
    m = cfg["model"]
    kind = m.get("mixer", "mean")
    if kind == "mean":
        return Mixer(m["width"], m["mixer_frames"])
    if kind == "attention":
        spec = m["attention"]
        return CausalAttention(m["width"], spec["heads"], max(1, round(spec["context_s"] / (frame_s(cfg) * rate))))
    if kind == "zipformer":
        return SharedAttention(m["width"], m["shared_attention"], chunk_frames(cfg, rate))
    raise ValueError(f"model.mixer {kind}: the ctc net knows mean, attention and zipformer")


def activation_of(cfg: dict) -> str:
    kind = cfg["model"].get("activation", "swish")
    if kind not in ACTIVATIONS:
        raise ValueError(f"model.activation {kind}: the ctc net knows {' and '.join(ACTIVATIONS)}")
    return kind


def norm_of(cfg: dict) -> str:
    kind = cfg["model"].get("norm", "rms")
    if kind not in NORMS:
        raise ValueError(f"model.norm {kind}: the ctc net knows {' and '.join(NORMS)}")
    return kind


def weighed_of(cfg: dict, rate: int) -> WeighedRuns | None:
    """How a stack of rate reads a run of frames, as model.downsampling names it: None for their mean."""
    kind = cfg["model"].get("downsampling", "mean")
    if kind not in DOWNSAMPLES:
        raise ValueError(f"model.downsampling {kind}: the ctc net knows {' and '.join(DOWNSAMPLES)}")
    return WeighedRuns(cfg["model"]["width"], rate) if kind == "learnt" and rate > 1 else None


def shares_of(cfg: dict) -> Tensor:
    """What a bypass or a combine starts as: model.bypass_init, once or for every channel as model.blend says."""
    m = cfg["model"]
    blend = m.get("blend", "scalar")
    if blend not in BLENDS:
        raise ValueError(f"model.blend {blend}: the ctc net knows {' and '.join(BLENDS)}")
    if blend == "channel":
        return torch.full((m["width"],), float(m["blend_floor"]["start"]))
    return torch.full((1,), float(m["bypass_init"]))


def blends(net: nn.Module) -> list[nn.Parameter]:
    """Every bypass, mid_bypass and combine of a net."""
    return [p for name, p in net.named_parameters() if name.rpartition(".")[2] in ("bypass", "mid_bypass", "combine")]


def blend_floor(cfg: dict, step: int) -> float | None:
    """The least a channel's share may be after step, falling in a line from model.blend_floor's start to its end over
    its steps; None for a net whose shares are free (KEHOACH 3.12)."""
    m = cfg["model"]
    if m.get("blend", "scalar") != "channel":
        return None
    f = m["blend_floor"]
    return f["start"] + (f["end"] - f["start"]) * min(1.0, step / f["steps"])


def layer(cfg: dict, kernel: int, rate: int = 1) -> Layer:
    """One encoder layer of the model section with the given depthwise kernel, in a stack of rate; what each block adds
    back starts at residual_init of its usual size, one number, or a feedforward's and the other blocks'."""
    m = cfg["model"]
    n_pitch = pitch.N_FEATURES if m.get("pitch_every_layer") else 0
    one = Layer(
        m["width"],
        m["ff_width"],
        kernel,
        mixer_of(cfg, rate),
        m["norm_eps"],
        shares_of(cfg),
        n_pitch,
        activation_of(cfg),
        norm_of(cfg),
        bool(m.get("mid_bypass")),
        chunk_frames(cfg, rate) if m.get("chunk_lookahead") else 0,
        m.get("pitch_init", 0.0),
    )
    with torch.no_grad():
        start = m.get("residual_init", 1.0)
        fed, other = start if isinstance(start, list) else (start, start)
        for block, end in zip(one.blocks(), one.added_back(), strict=True):
            for p in end.parameters():
                p.mul_(fed if isinstance(block, FeedForward) else other)
    return one


def build(cfg: dict) -> CtcNet:
    """The net of the model section of command_ctc.yaml, with the rnnt section's transducer when there is one; refuse a
    chunk the stacks cannot keep aligned."""
    m, f = cfg["model"], cfg["model"]["front"]
    n_mel = n_dims(cfg) - pitch.N_FEATURES
    strides = (f["hop_strides"], f["band_strides"])
    normed = (m["norm"] if m.get("front_norm") else None, m["norm_eps"])
    front = Front(
        n_mel, pitch.N_FEATURES, f["channels"], f["kernel"], *strides, m["width"], activation_of(cfg), *normed
    )
    if starts := m.get("front_init"):
        with torch.no_grad():
            for module, start in zip([*front.convs, front.proj], starts, strict=True):
                module.weight.mul_(start)
    stacks = [
        Stack(
            s["rate"],
            [layer(cfg, s["kernel"], s["rate"]) for _ in range(s["layers"])],
            shares_of(cfg),
            weighed_of(cfg, s["rate"]),
        )
        for s in m["stacks"]
    ]
    r = cfg.get("rnnt")
    rnnt = transducer.Transducer(m["width"], n_classes(), r["width"], r["context"]) if r else None
    lookahead = m.get("lookahead_frames", 0)
    net = CtcNet(front, stacks, m["width"], n_classes(), rnnt, lookahead, bool(m.get("pitch_every_layer")))
    if cfg["chunk_hops"] % net.chunk_multiple:
        raise ValueError(f"chunk_hops {cfg['chunk_hops']} is not a multiple of {net.chunk_multiple}")
    if m.get("chunk_lookahead") or m.get("mixer") == "zipformer":
        net.chunk_multiple = cfg["chunk_hops"]
    return net
