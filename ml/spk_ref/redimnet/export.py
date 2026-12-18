"""ReDimNet as ONNX for the asr service's POST /embed (KEHOACH 10.18):
`export.py <weights> <windows.npz> <out> <checkpoint> <package> <min_cosine>` writes <out>/model.onnx and
<out>/meta.json. The model is built as run.py builds it; torchaudio's mel spectrogram, whose complex STFT ONNX cannot
hold, gives way to the same sums as a real DFT by conv1d. Nothing is written unless the ONNX embedding of every window
of the npz, the float32 16 kHz audio cut at bounds, has at least min_cosine with the torch model's own, on the CPU."""

import hashlib
import importlib
import json
import sys
from itertools import pairwise
from pathlib import Path

import numpy as np
import onnxruntime as ort
import torch
from torch import nn
from torch.nn import functional

WRAPPERS = {"redimnet": ("redimnet.model", "ReDimNetWrap"), "redimnet2": ("redimnet2.redimnet2", "ReDimNet2Wrap")}
OPSET = 17
# The ONNX feeds one recording at a time, of any length: a journal note, or one passage of an enrolment.
AUDIO, EMBEDDING = "audio", "embedding"


class DftMelBanks(nn.Module):
    """MelBanks of ReDimNet with its torchaudio MelSpectrogram written as a real DFT: the same centred reflect pad,
    zero-padded window, power, filter bank, log and mean removal, in ops ONNX holds."""

    def __init__(self, banks: nn.Module) -> None:
        super().__init__()
        *lead, mel = banks.torchfbank
        spec = mel.spectrogram
        if not spec.center or spec.pad_mode != "reflect" or spec.power != 2.0 or spec.normalized or not spec.onesided:
            raise ValueError("only a centred, reflect-padded, unnormalised one-sided power spectrogram is written")
        self.lead = nn.Sequential(*lead)
        self.n_fft, self.hop = spec.n_fft, spec.hop_length
        window = torch.zeros(self.n_fft, dtype=torch.float64)
        offset = (self.n_fft - spec.win_length) // 2
        window[offset : offset + spec.win_length] = spec.window.double()
        bins = self.n_fft // 2 + 1
        angle = 2.0 * torch.pi * torch.outer(torch.arange(bins), torch.arange(self.n_fft)).double() / self.n_fft
        basis = torch.cat([torch.cos(angle), -torch.sin(angle)]) * window
        self.register_buffer("basis", basis.float().unsqueeze(1))
        self.register_buffer("banks", mel.mel_scale.fb.float())
        self.bins = bins

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        x = self.lead(x)
        x = functional.pad(x.unsqueeze(1), (self.n_fft // 2, self.n_fft // 2), mode="reflect")
        parts = functional.conv1d(x, self.basis, stride=self.hop)
        power = parts[:, : self.bins] ** 2 + parts[:, self.bins :] ** 2
        x = torch.matmul(power.transpose(1, 2), self.banks).transpose(1, 2)
        x = torch.log(x + 1e-6)
        return x - x.mean(dim=-1, keepdim=True)


def build(weights: Path, checkpoint: str, package: str) -> nn.Module:
    sys.path.insert(0, str(weights))
    module, wrapper = WRAPPERS[package]
    saved = torch.load(weights / checkpoint, map_location="cpu")
    model = getattr(importlib.import_module(module), wrapper)(**saved["model_config"])
    loaded = model.load_state_dict(saved["state_dict"])
    if loaded.missing_keys or loaded.unexpected_keys:
        raise ValueError(f"{checkpoint}: {loaded}")
    return model.eval()


def unit(x: np.ndarray) -> np.ndarray:
    return x / np.linalg.norm(x, axis=-1, keepdims=True)


def main() -> int:
    weights, windows, out = (Path(a) for a in sys.argv[1:4])
    checkpoint, package, min_cosine = sys.argv[4], sys.argv[5], float(sys.argv[6])
    torch.set_num_threads(4)
    model = build(weights, checkpoint, package)
    with np.load(windows) as f:
        audio, bounds = f["audio"], f["bounds"]
    clips = [audio[lo:hi] for lo, hi in pairwise(bounds)]
    with torch.no_grad():
        wanted = np.stack([model(torch.from_numpy(clip)[None])[0].numpy() for clip in clips])
        model.spec = DftMelBanks(model.spec).eval()
        out.mkdir(parents=True, exist_ok=True)
        onnx_path = out / "model.onnx"
        torch.onnx.export(
            model,
            (torch.from_numpy(clips[0])[None],),
            str(onnx_path),
            input_names=[AUDIO],
            output_names=[EMBEDDING],
            dynamic_axes={AUDIO: {1: "samples"}},
            opset_version=OPSET,
            dynamo=False,
        )
    session = ort.InferenceSession(str(onnx_path), providers=["CPUExecutionProvider"])
    got = np.stack([session.run([EMBEDDING], {AUDIO: clip[None]})[0][0] for clip in clips])
    cosines = np.sum(unit(got) * unit(wanted), axis=1)
    lengths_s = [len(clip) / 16000 for clip in clips]
    span = f"{min(lengths_s):.1f}-{max(lengths_s):.1f} s"
    print(f"{len(clips)} windows of {span}: cosine to torch min {cosines.min():.7f}")
    if cosines.min() < min_cosine:
        onnx_path.unlink()
        print(f"ONNX refused: cosine {cosines.min():.7f} under {min_cosine}", file=sys.stderr)
        return 1
    meta = {
        "checkpoint": checkpoint,
        "checkpoint_sha256": hashlib.sha256((weights / checkpoint).read_bytes()).hexdigest(),
        "dims": int(got.shape[1]),
        "opset": OPSET,
        "windows": len(clips),
        "min_cosine": float(cosines.min()),
        "onnx_sha256": hashlib.sha256(onnx_path.read_bytes()).hexdigest(),
    }
    (out / "meta.json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
