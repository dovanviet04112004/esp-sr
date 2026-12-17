"""Does a synthetic clip say its text? The command branch's net scores the text's own units on the clip against its free
unit loop, as the device scores a command (KEHOACH 3.11, 3.12): it tells a lone phrase of two syllables, which a
transcriber mishears, from hiss or a wrong word. Used by synth select."""

from __future__ import annotations

import math
from pathlib import Path

import numpy as np

from srpipe.core.audio_io import ItemReader
from srpipe.core.config import ML_ROOT, device_of
from srpipe.dsp.spec.mel import Mel, MelConfig
from srpipe.dsp.spec.stft import Stft
from srpipe.generated import grid
from srpipe.scenes import device
from srpipe.tasks.command import eval as gate
from srpipe.tasks.command.ctc.postproc import ctc_score

FLOOR_SEED = 20261217
PITCH_DIMS = gate.HOLDS["pitch"]


def log_mel(x: np.ndarray, spec: dict, mel: Mel, active_below_peak_db: float) -> np.ndarray:
    """The log-mel of a clip brought to spec's level, silence around it as pads_s asks, over a faint white floor: the
    net never heard digital silence."""
    loud = device.active_rms(x, active_below_peak_db) if np.any(x) else 1.0
    before, after = (np.zeros(round(s * grid.SAMPLE_RATE_HZ), np.float32) for s in spec["pads_s"])
    padded = np.concatenate([before, x * np.float32(10.0 ** (spec["level_dbfs"] / 20.0) / max(loud, 1e-9)), after])
    floor = np.random.default_rng(FLOOR_SEED).standard_normal(len(padded)).astype(np.float32)
    heard = np.clip(padded + np.float32(10.0 ** (spec["floor_dbfs"] / 20.0)) * floor, -1.0, 1.0)
    hops, stft = len(heard) // grid.HOP_SAMPLES, Stft()
    cut = heard[: hops * grid.HOP_SAMPLES].reshape(hops, grid.HOP_SAMPLES).astype(np.float32)
    return np.stack([mel.log(stft.analyze(hop)) for hop in cut]).astype(np.float32)


def gaps(spec: dict, root: Path, items: list[str], texts: list[list[str]]) -> list[list[int]]:
    """Per item under root the gap of each of its texts, thousandths of a nat a frame of the command window, the pitch
    dims at their train mean; spec is synth.said."""
    import torch

    net = gate.load_ctc(ML_ROOT / spec["run"])
    device_cfg, on = device_of(net.cfg), "cuda" if torch.cuda.is_available() else "cpu"
    net.model.to(on)
    mel, reader = Mel(MelConfig(**device_cfg["features"])), ItemReader(root)
    below, per_frames = (
        device_cfg["talker"]["active_below_peak_db"],
        ctc_score.window_frames(net.model.front.hop_stride),
    )
    out = []
    for item, said in zip(items, texts, strict=True):
        x = log_mel(reader.read(item).astype(np.float32), spec, mel, below)
        x = gate.held(np.pad(x, ((0, 0), (0, gate.N_PITCH))), PITCH_DIMS, net.mean)
        window, frames = gate.normalised_window(net, x)
        with torch.no_grad():
            log_probs = net.model(window.to(on)).log_softmax(1)[0, :, :frames].cpu().numpy()
        free, table = ctc_score.free_score(log_probs, per_frames), ctc_score.exp_wide(log_probs)
        scores = ctc_score.command_scores(table, [ctc_score.variants(t) for t in said], per_frames)
        out.append([ctc_score.milli(np.float32(free - s)) if math.isfinite(s) else ctc_score.CAP for s in scores])
    return out
