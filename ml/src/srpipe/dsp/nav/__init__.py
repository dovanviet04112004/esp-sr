"""Mirror of firmware dsp_nav: the helmet camera's place from its MPU-6500 and GPS (KEHOACH 3.20).

attitude levels the board from its gyro and gravity, steps finds the wearer's steps and motion state, fuse is the
position EKF, chain runs them as the board does from raw samples and fixes. Every number comes from the nav section of
contracts/sensing.yaml through NavConfig.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from srpipe.core.config import ML_ROOT, load_yaml

SENSING = ML_ROOT.parent / "contracts" / "sensing.yaml"


@dataclass(frozen=True)
class NavConfig:
    """The nav section of sensing.yaml, nested dictionaries kept as they are."""

    rate_hz: int
    tick_ms: int
    report_moving_s: int
    att: dict
    steps: dict
    motion: dict
    fuse: dict
    camera: dict
    imu: dict
    accept: dict

    @classmethod
    def load(cls, path: Path = SENSING) -> NavConfig:
        nav = load_yaml(path)["nav"]
        return cls(
            rate_hz=int(nav["imu"]["rate_hz"]),
            tick_ms=int(nav["tick_ms"]),
            report_moving_s=int(nav["report_moving_s"]),
            att=dict(nav["att"]),
            steps=dict(nav["steps"]),
            motion=dict(nav["motion"]),
            fuse=dict(nav["fuse"]),
            camera=dict(nav["camera"]),
            imu=dict(nav["imu"]),
            accept=dict(nav["accept"]),
        )
