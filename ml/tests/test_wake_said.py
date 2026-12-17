"""The gap of a synthetic clip: small for the text it says, large for any other or for silence, one at every level."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

from srpipe.core.audio_io import write_wav
from srpipe.core.config import front_of, load_yaml
from srpipe.dsp.spec.mel import Mel, MelConfig
from srpipe.generated import grid
from srpipe.tasks.command.ctc import CONFIG as CTC_CONFIG
from srpipe.tasks.command.ctc.postproc import ctc_score
from srpipe.tasks.wake import CONFIG

torch = pytest.importorskip("torch")

from srpipe.tasks.command import eval as gate  # noqa: E402
from srpipe.tasks.wake import said  # noqa: E402


class Spelling(torch.nn.Module):
    """A net that gives each unit of one text in turn, whatever it reads: 44 units and the blank, a frame every two
    hops, as the command net's front has it."""

    def __init__(self, text: str) -> None:
        super().__init__()
        self.units, self.chunk_multiple = [int(u) + 1 for u in ctc_score.variants(text)[0]], 16
        self.front = SimpleNamespace(hop_stride=2)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        logits = torch.full((1, ctc_score.n_classes(), x.shape[2] // 2), -8.0)
        logits[0, ctc_score.BLANK] = 8.0
        for k, unit in enumerate(self.units):
            logits[0, :, 4 + 2 * k] = -8.0
            logits[0, unit, 4 + 2 * k] = 8.0
        return logits


def test_the_gap_tells_the_text_a_clip_says_from_any_other(tmp_path: Path, monkeypatch) -> None:
    cfg = load_yaml(CONFIG)
    spec, trained = cfg["synth"]["said"], load_yaml(CTC_CONFIG)
    dims = front_of(trained)["features"]["n_bands"] + gate.N_PITCH
    net = gate.Ctc(Spelling(cfg["word"]), np.zeros(dims, np.float32), np.ones(dims, np.float32), [], [], trained)
    monkeypatch.setattr(gate, "load_ctc", lambda run: net)
    tone = 0.1 * np.sin(2 * np.pi * 200 * np.arange(grid.SAMPLE_RATE_HZ) / grid.SAMPLE_RATE_HZ)
    write_wav(tmp_path / "a.wav", tone)
    write_wav(tmp_path / "silent.wav", np.zeros(grid.SAMPLE_RATE_HZ // 2))
    ((word, other), (silent,)) = said.gaps(
        spec, tmp_path, ["a.wav", "silent.wav"], [[cfg["word"], "bật đèn"], ["bừng ơi"]]
    )
    assert word < 5 < spec["gap_permille"] < other
    assert silent > word


def test_a_clip_reaches_the_net_at_one_level_whatever_it_was_made_at(tmp_path: Path) -> None:
    """A near-silent clip is judged as the simulation plays it, brought up to a talker's level (wake.md 21)."""
    spec = load_yaml(CONFIG)["synth"]["said"]
    mel = Mel(MelConfig(**front_of(load_yaml(CTC_CONFIG))["features"]))
    tone = np.sin(2 * np.pi * 200 * np.arange(grid.SAMPLE_RATE_HZ) / grid.SAMPLE_RATE_HZ).astype(np.float32)
    loud, faint = (said.log_mel(g * tone, spec, mel, 40.0) for g in (0.5, 0.005))
    np.testing.assert_allclose(loud, faint, atol=0.05)
    lead = round(spec["pads_s"][0] * grid.SAMPLE_RATE_HZ / grid.HOP_SAMPLES)
    assert loud[lead + 5].max() - loud[2].max() > 5.0
