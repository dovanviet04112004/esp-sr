"""srpipe.tasks.command.ctc.model.attention: each frame's weights over its chunk and the chunks of context before it are
the softmax Zipformer's paper gives, and what they sum is what a cache of that many frames holds."""

from __future__ import annotations

import math

import pytest

torch = pytest.importorskip("torch")

from srpipe.tasks.command.ctc.model import attention  # noqa: E402

SPEC = {"heads": 2, "query": 3, "value": 2, "place": 2, "code": 8, "hidden": 0.5, "context_chunks": 2}
WIDTH, FRAMES, CHUNKS = 8, 3, 5
WINDOW = (SPEC["context_chunks"] + 1) * FRAMES


@pytest.fixture
def shared() -> attention.SharedAttention:
    torch.manual_seed(0)
    return attention.SharedAttention(WIDTH, SPEC, FRAMES).double().eval()


def seen_by(x: torch.Tensor, t: int) -> torch.Tensor:
    """The frames of x (channels, time) frame t sees, oldest first, zeros ahead of the first."""
    end = (t // FRAMES + 1) * FRAMES
    return torch.cat([torch.zeros(x.shape[0], WINDOW, dtype=x.dtype), x], dim=1)[:, end : end + WINDOW]


def test_a_distance_has_zipformers_code() -> None:
    width, distances = 8, torch.arange(-5, 6, dtype=torch.float64)
    codes = attention.place_codes(distances, width)
    for d, code in zip(distances.tolist(), codes, strict=True):
        near = math.copysign(math.sqrt(width) * (math.log(abs(d) + math.sqrt(width)) - math.log(math.sqrt(width))), d)
        angle = math.atan(near / (width / (2 * math.pi)))
        want = [f(k * angle) for k in range(1, width // 2 + 1) for f in (math.cos, math.sin)]
        torch.testing.assert_close(code, torch.tensor([*want[:-1], 1.0], dtype=torch.float64))


def test_the_weights_are_a_softmax_of_content_and_distance_over_what_a_frame_sees(shared) -> None:
    w, x = shared.weights, torch.randn(2, WIDTH, CHUNKS * FRAMES, dtype=torch.float64)
    with torch.no_grad():
        got = w(x)
        q, k, p = w.proj(x).split([6, 6, 4], dim=1)
        for t in range(x.shape[2]):
            keys = seen_by(k[1], t)
            ahead = torch.arange(WINDOW) - (WINDOW - FRAMES) - t % FRAMES
            codes = w.places(attention.place_codes(ahead.double(), SPEC["code"])).reshape(WINDOW, 2, 2)
            for h in range(2):
                scores = q[1, 3 * h : 3 * h + 3, t] @ keys[3 * h : 3 * h + 3]
                scores = scores + codes[:, h] @ p[1, 2 * h : 2 * h + 2, t]
                torch.testing.assert_close(got[1, h, t // FRAMES, t % FRAMES], scores.softmax(0))


def test_both_attentions_sum_what_a_frame_sees_and_nothing_older_or_of_a_later_chunk(shared) -> None:
    x = torch.randn(1, WIDTH, CHUNKS * FRAMES, dtype=torch.float64)
    with torch.no_grad():
        weights = shared.weights(x)
        first, gated = shared.first(x, weights), shared.nonlinear(x, weights)
        values = shared.first.values(x)[0]
        gate, seen, beside = shared.nonlinear.gated(x)[0].chunk(3)
        for t in range(x.shape[2]):
            row = weights[0, :, t // FRAMES, t % FRAMES]
            summed = torch.cat([seen_by(values, t)[2 * h : 2 * h + 2] @ row[h] for h in range(2)])
            torch.testing.assert_close(first[0, :, t], shared.first.proj(summed[None, :, None])[0, :, 0])
            summed = seen_by(seen * torch.tanh(gate), t) @ row[0] * beside[:, t]
            torch.testing.assert_close(gated[0, :, t], shared.nonlinear.proj(summed[None, :, None])[0, :, 0])


def test_a_chunk_run_behind_its_context_alone_gives_what_the_whole_gives(shared) -> None:
    """What a cache of the context's frames holds is all a chunk needs."""
    x = torch.randn(1, WIDTH, CHUNKS * FRAMES, dtype=torch.float64)
    with torch.no_grad():
        whole = shared.second(x, shared.weights(x))
        behind = x[:, :, -WINDOW:]
        torch.testing.assert_close(shared.second(behind, shared.weights(behind))[:, :, -FRAMES:], whole[:, :, -FRAMES:])
