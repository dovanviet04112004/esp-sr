"""Zipformer's attention for the ctc net (Yao et al., ICLR 2024, section 3.1; KEHOACH 3.12): a layer works its weights
out once, from its input, and uses them three times. A frame sees the whole of its chunk and the chunks of context
before it, which is what the chip holds when it runs the chunk; ahead of the first chunk keys and values are zero, as
a cache starts. Written so that esp_ppq_patches.chunk_attention finds it in the exported graph."""

from __future__ import annotations

import math

import torch
from torch import Tensor, nn

PLACE_SCALE = 0.05  # of its usual size, where the projection of places starts


def place_codes(distances: Tensor, width: int) -> Tensor:
    """Zipformer's compact code of each distance in frames, (*distances, width): near distances far apart, far ones
    close together, the last number one."""
    reach = math.sqrt(width)
    squeezed = reach * distances.sign() * torch.log1p(distances.abs() / reach)
    turns = torch.atan(squeezed * 2 * math.pi / width)[..., None] * torch.arange(1, width // 2 + 1)
    codes = torch.stack([turns.cos(), turns.sin()], dim=-1).flatten(-2)
    codes[..., -1] = 1.0
    return codes


class Windows(nn.Module):
    """A map (batch, channels, time) as the frames each of its chunks sees: (batch, channels, chunks, window), the
    chunks of context first, then the chunk itself."""

    def __init__(self, channels: int, frames: int, context_chunks: int) -> None:
        super().__init__()
        self.channels, self.frames, self.context_chunks = channels, frames, context_chunks

    def forward(self, x: Tensor) -> Tensor:
        context = self.context_chunks
        chunks = nn.functional.pad(x, (context * self.frames, 0)).reshape(x.shape[0], self.channels, -1, self.frames)
        behind = [chunks[:, :, k : k - context] for k in range(context)]
        return torch.cat([*behind, chunks[:, :, context:]], dim=3)


class ChunkWeights(nn.Module):
    """Each head's weights of the frames each frame sees, (batch, heads, chunks, frames, window): a softmax of query
    times key, plus the frame's place query times the code of the distance between the two."""

    def __init__(self, width: int, spec: dict, frames: int) -> None:
        super().__init__()
        self.heads, self.query, self.place = spec["heads"], spec["query"], spec["place"]
        self.frames, self.window = frames, (spec["context_chunks"] + 1) * frames
        self.proj = nn.Conv1d(width, self.heads * (2 * self.query + self.place), 1)
        self.places = nn.Linear(spec["code"], self.heads * self.place, bias=False)
        self.start = self.query**-0.25  # in place of dividing the scores by sqrt(query)
        with torch.no_grad():
            for p in self.proj.parameters():
                p.mul_(self.start)
            self.places.weight.mul_(PLACE_SCALE)
        self.keys = Windows(self.heads * self.query, frames, spec["context_chunks"])
        ahead = torch.arange(self.window) - torch.arange(frames)[:, None] - (self.window - frames)
        self.register_buffer("codes", place_codes(ahead.float(), spec["code"]), persistent=False)

    def table(self) -> Tensor:
        """What a place query is multiplied by, (heads, place, frames, window)."""
        return self.places(self.codes).reshape(self.frames, self.window, self.heads, self.place).permute(2, 3, 0, 1)

    def scores(self, x: Tensor) -> Tensor:
        """What the softmax takes, (batch, heads, chunks, frames, window)."""
        batch, (h, q) = x.shape[0], (self.heads, self.query)
        queries, keys, places = self.proj(x).split([h * q, h * q, h * self.place], dim=1)
        queries = queries.reshape(batch, h, q, -1, self.frames)
        places = places.reshape(batch, h, self.place, -1, self.frames)
        keys = self.keys(keys).reshape(batch, h, q, -1, self.window)
        scores = torch.einsum("bhdnc,bhdnw->bhncw", queries, keys)
        return scores + torch.einsum("bhmnc,hmcw->bhncw", places, self.table())

    def forward(self, x: Tensor) -> Tensor:
        return self.scores(x).softmax(-1)


class Attend(nn.Module):
    """The sum of a map's frames each frame sees, by the weights of the first heads heads, each head its share of the
    channels: (batch, channels, time), as the map."""

    def __init__(self, channels: int, heads: int, spec: dict, frames: int) -> None:
        super().__init__()
        self.channels, self.heads, self.frames = channels, heads, frames
        self.seen = Windows(channels, frames, spec["context_chunks"])

    def forward(self, x: Tensor, weights: Tensor) -> Tensor:
        batch, each, window = x.shape[0], self.channels // self.heads, (self.seen.context_chunks + 1) * self.frames
        seen = self.seen(x).reshape(batch, self.heads, each, -1, window)
        return torch.einsum("bhncw,bhdnw->bhdnc", weights[:, : self.heads], seen).reshape(batch, self.channels, -1)


class SelfAttention(nn.Module):
    """Every head's values summed by its weights, projected."""

    def __init__(self, width: int, spec: dict, frames: int) -> None:
        super().__init__()
        channels = spec["heads"] * spec["value"]
        self.values = nn.Conv1d(width, channels, 1)
        self.attend = Attend(channels, spec["heads"], spec, frames)
        self.proj = nn.Conv1d(channels, width, 1)

    def forward(self, x: Tensor, weights: Tensor) -> Tensor:
        return self.proj(self.attend(self.values(x), weights))


class NonLinearAttention(nn.Module):
    """One gated map summed by the first head's weights, then multiplied by another, projected."""

    def __init__(self, width: int, spec: dict, frames: int) -> None:
        super().__init__()
        self.hidden = int(spec["hidden"] * width)
        self.gated = nn.Conv1d(width, 3 * self.hidden, 1)
        self.attend = Attend(self.hidden, 1, spec, frames)
        self.proj = nn.Conv1d(self.hidden, width, 1)

    def forward(self, x: Tensor, weights: Tensor) -> Tensor:
        gate, seen, beside = self.gated(x).chunk(3, dim=1)
        return self.proj(self.attend(seen * torch.tanh(gate), weights) * beside)


class SharedAttention(nn.Module):
    """A layer's weights and what reads them: the non-linear attention and a self-attention in its first half, another
    self-attention in its second."""

    def __init__(self, width: int, spec: dict, frames: int) -> None:
        super().__init__()
        self.weights = ChunkWeights(width, spec, frames)
        self.nonlinear = NonLinearAttention(width, spec, frames)
        self.first, self.second = SelfAttention(width, spec, frames), SelfAttention(width, spec, frames)
