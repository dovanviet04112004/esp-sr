"""Silero VAD's 16 kHz network after its STFT, rewritten in torch for esp-dl from the weights of its ONNX graph
(KEHOACH 3.10): the four convolutions over the magnitudes dsp_spec/silero_front gives a chunk, the LSTM cell as two
Gemm and its gates with h and c as ports, the output; one 32 ms chunk a call."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import torch
from torch import nn

from srpipe.dsp.spec import silero_front

HIDDEN = 128
BASIS = "model.stft.forward_basis_buffer"
INPUTS, OUTPUTS = ["mag", "h", "c"], ["p", "h_next", "c_next"]
ENCODER = [(silero_front.BINS, 128, 1), (128, 64, 2), (64, 64, 2), (64, 128, 1)]  # in, out, stride of each 3-tap conv


class SileroBody(nn.Module):
    """A chunk's magnitudes as (1, BINS, 1, FRAMES), the LSTM's h and c as (1, HIDDEN); out the speech probability
    (1, 1), then h and c after the chunk."""

    def __init__(self, weights: dict[str, np.ndarray]) -> None:
        super().__init__()
        self.enc = nn.ModuleList()
        for k, (cin, cout, stride) in enumerate(ENCODER):
            conv = nn.Conv2d(cin, cout, (1, 3), stride=(1, stride), padding=(0, 1))
            conv.weight.data = torch.from_numpy(weights[f"model.encoder.{k}.reparam_conv.weight"].copy()).unsqueeze(2)
            conv.bias.data = torch.from_numpy(weights[f"model.encoder.{k}.reparam_conv.bias"].copy())
            self.enc.append(conv)
        self.ih, self.hh = nn.Linear(HIDDEN, 4 * HIDDEN), nn.Linear(HIDDEN, 4 * HIDDEN)
        self.out = nn.Linear(HIDDEN, 1)
        for layer, name in ((self.ih, "ih"), (self.hh, "hh")):
            layer.weight.data = torch.from_numpy(weights[f"model.decoder.rnn.weight_{name}"].copy())
            layer.bias.data = torch.from_numpy(weights[f"model.decoder.rnn.bias_{name}"].copy())
        self.out.weight.data = torch.from_numpy(weights["model.decoder.decoder.2.weight"].reshape(1, HIDDEN).copy())
        self.out.bias.data = torch.from_numpy(weights["model.decoder.decoder.2.bias"].copy())

    def forward(self, mag: torch.Tensor, h: torch.Tensor, c: torch.Tensor) -> tuple[torch.Tensor, ...]:
        y = mag
        for conv in self.enc:
            y = torch.relu(conv(y))
        # PyTorch's gate order: input, forget, cell, output.
        i, f, g, o = (self.ih(y.reshape(1, HIDDEN)) + self.hh(h)).split(HIDDEN, dim=1)
        c_next = torch.sigmoid(f) * c + torch.sigmoid(i) * torch.tanh(g)
        h_next = torch.sigmoid(o) * torch.tanh(c_next)
        return torch.sigmoid(self.out(torch.relu(h_next))), h_next, c_next


def onnx_weights(path: Path) -> dict[str, np.ndarray]:
    import onnx
    from onnx import numpy_helper

    return {t.name: numpy_helper.to_array(t) for t in onnx.load(str(path)).graph.initializer}


def load(path: Path) -> SileroBody:
    return SileroBody(onnx_weights(path)).eval()


def window(path: Path) -> np.ndarray:
    """The front end's window, from the pinned model's STFT basis."""
    return silero_front.window_of(onnx_weights(path)[BASIS])


def as_input(mags: np.ndarray) -> np.ndarray:
    """(FRAMES, BINS) magnitudes as the network's (1, BINS, 1, FRAMES) input."""
    return np.ascontiguousarray(np.asarray(mags, dtype=np.float32).T[None, :, None, :])


def zero_state() -> tuple[np.ndarray, np.ndarray]:
    return np.zeros((1, HIDDEN), np.float32), np.zeros((1, HIDDEN), np.float32)


def stream(net: SileroBody, mags: np.ndarray) -> np.ndarray:
    """The float speech probability of each chunk's (FRAMES, BINS) magnitudes, the state carried from zero."""
    h, c = (torch.from_numpy(s) for s in zero_state())
    out = np.empty(len(mags), dtype=np.float32)
    with torch.no_grad():
        for k, m in enumerate(mags):
            p, h, c = net(torch.from_numpy(as_input(m)), h, c)
            out[k] = float(p)
    return out
