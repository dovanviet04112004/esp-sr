"""One line in the boards' voice: KhanhTTS-OmniVoice cloning the take the kiosk of face attendance speaks with."""

from __future__ import annotations

import gc
import time
from pathlib import Path

import checks
import numpy as np
import soxr
import torch
import yaml
from huggingface_hub import snapshot_download

CONFIG = Path(__file__).resolve().parent / "speech.yaml"
MODEL_HZ = 24000  # what OmniVoice speaks at


def settings() -> dict:
    return yaml.safe_load(CONFIG.read_text(encoding="utf-8"))


class Voice:
    """The model and the voice it clones, on the GPU from the first line until idle_release_s without one."""

    def __init__(self, config: dict) -> None:
        self.config = config
        self.model = None
        self.clone = None
        self.used_at = 0.0

    def _load(self) -> None:
        from omnivoice import OmniVoice

        repo, revision = self.config["model"].split("@")
        self.model = OmniVoice.from_pretrained(
            snapshot_download(repo, revision=revision, ignore_patterns=["*.pkl"]),
            device_map="cuda:0",
            dtype=torch.float16,
        )
        designed = self.config["designed"]
        take = self._speak(designed["text"], designed["seconds"], designed["seed"], instruct=[designed["voice"]])
        self.clone = self.model.create_voice_clone_prompt(
            ref_audio=(torch.from_numpy(take)[None], MODEL_HZ), ref_text=designed["text"]
        )

    def _speak(self, line: str, seconds: float, seed: int, **voice) -> np.ndarray:
        torch.manual_seed(seed)
        # Left to itself the model pads a short line out and fills it by reading the voice's description aloud.
        audio = self.model.generate(text=[line], language=self.config["language"], duration=[seconds], **voice)[0]
        return np.asarray(audio, dtype=np.float32)

    def seconds(self, line: str) -> float:
        """How long a take of line is asked to be, its inner marks given their room."""
        pace = self.config["pace"]
        body = line.rstrip(",.?! ")
        stops = sum(body.count(mark) for mark in ".?!")
        return (
            pace["syllable_s"] * checks.syllables(line)
            + pace["pad_s"]
            + pace["comma_s"] * body.count(",")
            + pace["stop_s"] * stops
        )

    def take(self, line: str, seed: int) -> np.ndarray:
        """One take of line at shape.rate_hz, as the model left it."""
        if self.model is None:
            self._load()
        self.used_at = time.monotonic()
        audio = self._speak(line, self.seconds(line), seed, voice_clone_prompt=[self.clone])
        return soxr.resample(audio, MODEL_HZ, self.config["shape"]["rate_hz"], quality="VHQ")

    def release_if_idle(self) -> None:
        if self.model is not None and time.monotonic() - self.used_at > self.config["idle_release_s"]:
            self.model = self.clone = None
            gc.collect()
            torch.cuda.empty_cache()
            print("idle, GPU memory released", flush=True)
