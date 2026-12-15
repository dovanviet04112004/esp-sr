"""The punctuation net of KEHOACH 3.21: BERT, named as its checkpoints are, with a mark, a case and the log-odds of a
cue's end for every piece."""

from __future__ import annotations

from pathlib import Path

import torch
from torch import Tensor, nn
from torch.nn import functional

from srpipe.tasks import punct

HIDDEN, LAYERS, HEADS, FEED_FORWARD, POSITIONS, KINDS = 768, 12, 12, 3072, 512, 2
NORM_EPS = 1e-12
# The rows of dragonSwing/vibert-capu's one GECToR head that mean what each of the two heads here says.
MARK_ROWS = ("$KEEP", "$APPEND_,", "$APPEND_.", "$APPEND_:", "$APPEND_?")
CASE_ROWS = ("$KEEP", "$TRANSFORM_CASE_CAPITAL", "$TRANSFORM_CASE_UPPER")
GECTOR_LABELS = (
    "$KEEP", "$TRANSFORM_CASE_CAPITAL", "$APPEND_,", "$APPEND_.", "$TRANSFORM_VERB_VB_VBN", "$TRANSFORM_CASE_UPPER",
    "$APPEND_:", "$APPEND_?", "$TRANSFORM_VERB_VB_VBC", "$TRANSFORM_CASE_LOWER", "$TRANSFORM_CASE_CAPITAL_1",
    "$TRANSFORM_CASE_UPPER_-1", "$MERGE_SPACE", "@@UNKNOWN@@", "@@PADDING@@",
)  # fmt: skip


class Embeddings(nn.Module):
    def __init__(self, pieces: int, dropout: float) -> None:
        super().__init__()
        self.word_embeddings = nn.Embedding(pieces, HIDDEN)
        self.position_embeddings = nn.Embedding(POSITIONS, HIDDEN)
        self.token_type_embeddings = nn.Embedding(KINDS, HIDDEN)
        self.LayerNorm = nn.LayerNorm(HIDDEN, eps=NORM_EPS)
        self.dropout = nn.Dropout(dropout)

    def forward(self, ids: Tensor) -> Tensor:
        at = torch.arange(ids.shape[1], device=ids.device)
        x = self.word_embeddings(ids) + self.position_embeddings(at) + self.token_type_embeddings(torch.zeros_like(ids))
        return self.dropout(self.LayerNorm(x))


class SelfAttention(nn.Module):
    def __init__(self) -> None:
        super().__init__()
        self.query, self.key, self.value = (nn.Linear(HIDDEN, HIDDEN) for _ in range(3))

    def forward(self, x: Tensor, mask: Tensor) -> Tensor:
        batch, length, _ = x.shape
        q, k, v = (f(x).view(batch, length, HEADS, -1).transpose(1, 2) for f in (self.query, self.key, self.value))
        out = functional.scaled_dot_product_attention(q, k, v, attn_mask=mask)
        return out.transpose(1, 2).reshape(batch, length, HIDDEN)


class Residual(nn.Module):
    """A block's output: projected, added to what came in, normalised after (BERT's post-norm)."""

    def __init__(self, width: int, dropout: float) -> None:
        super().__init__()
        self.dense = nn.Linear(width, HIDDEN)
        self.LayerNorm = nn.LayerNorm(HIDDEN, eps=NORM_EPS)
        self.dropout = nn.Dropout(dropout)

    def forward(self, x: Tensor, came_in: Tensor) -> Tensor:
        return self.LayerNorm(came_in + self.dropout(self.dense(x)))


class Layer(nn.Module):
    def __init__(self, dropout: float) -> None:
        super().__init__()
        self.attention = nn.ModuleDict({"self": SelfAttention(), "output": Residual(HIDDEN, dropout)})
        self.intermediate = nn.ModuleDict({"dense": nn.Linear(HIDDEN, FEED_FORWARD)})
        self.output = Residual(FEED_FORWARD, dropout)

    def forward(self, x: Tensor, mask: Tensor) -> Tensor:
        x = self.attention["output"](self.attention["self"](x, mask), x)
        return self.output(functional.gelu(self.intermediate["dense"](x)), x)


class PunctNet(nn.Module):
    """Pieces (batch, length) and their padding mask to mark logits, case logits and one cut logit for every piece."""

    def __init__(self, pieces: int, dropout: float = 0.1) -> None:
        super().__init__()
        self.embeddings = Embeddings(pieces, dropout)
        self.encoder = nn.ModuleDict({"layer": nn.ModuleList(Layer(dropout) for _ in range(LAYERS))})
        self.dropout = nn.Dropout(dropout)
        self.mark_head = nn.Linear(HIDDEN, len(punct.MARKS))
        self.case_head = nn.Linear(HIDDEN, len(punct.CASES))
        self.cut_head = nn.Linear(HIDDEN, 1)

    def forward(self, ids: Tensor, mask: Tensor) -> tuple[Tensor, Tensor, Tensor]:
        x = self.embeddings(ids)
        seen = mask[:, None, None, :].bool()
        for layer in self.encoder["layer"]:
            x = layer(x, seen)
        x = self.dropout(x)
        return self.mark_head(x), self.case_head(x), self.cut_head(x).squeeze(-1)


def from_gector(weights: Path, dropout: float) -> PunctNet:
    """The net started from dragonSwing/vibert-capu: its encoder, and the rows of its one head that fit the marks and
    the cases; it knows nothing of cuts."""
    state = torch.load(weights, map_location="cpu", mmap=True, weights_only=True)
    net = PunctNet(state["bert.embeddings.word_embeddings.weight"].shape[0], dropout)
    body = {k.removeprefix("bert."): v for k, v in state.items() if k.startswith("bert.")}
    kept = {k: v for k, v in body.items() if "pooler" not in k and "position_ids" not in k}
    missing, unexpected = net.load_state_dict(kept, strict=False)
    if unexpected or {m.split(".")[0] for m in missing} != {"mark_head", "case_head", "cut_head"}:
        raise ValueError(f"{weights}: not the pinned checkpoint, missing {missing[:4]}, unexpected {unexpected[:4]}")
    with torch.no_grad():
        for head, rows in ((net.mark_head, MARK_ROWS), (net.case_head, CASE_ROWS)):
            at = [GECTOR_LABELS.index(row) for row in rows]
            head.weight.copy_(state["classifier.weight"][at])
            head.bias.copy_(state["classifier.bias"][at])
    return net
