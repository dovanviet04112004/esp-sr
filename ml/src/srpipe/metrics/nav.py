"""Scores of dsp_nav on a labelled scene (KEHOACH 3.20): horizontal error, the photos' error at stops, the motion
state against the truth, false moves while still, steps, heading, and whether the reported accuracy holds the error."""

from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np

from srpipe.dsp.nav import NavConfig
from srpipe.dsp.nav.chain import Chain
from srpipe.dsp.nav.steps import Motion

RECORD_DELAY_S = 2.0  # svc_capture builds the record this long after
MOVING = (Motion.WALK, Motion.RUN, Motion.RIDE, Motion.MOVE)
SAMPLE_EVERY_S = 1.0


@dataclass
class SceneScore:
    name: str
    p68_m: float
    p95_m: float
    max_m: float
    photo_m: list[float]
    state_ok: float  # share of seconds the motion state matches the truth
    false_move_s: float  # seconds reported moving while the truth stands or is still
    steps_found: int
    steps_true: int
    inside_r68: float  # share of seconds inside the reported 68 % radius
    azimuth_p68_deg: float | None
    refused: int

    def line(self) -> str:
        photos = ", ".join(f"{e:.1f}" for e in self.photo_m) or "-"
        azimuth = "-" if self.azimuth_p68_deg is None else f"{self.azimuth_p68_deg:.0f}°"
        return (
            f"{self.name:14} err p68 {self.p68_m:5.1f} p95 {self.p95_m:5.1f} max {self.max_m:6.1f} m | "
            f"photos {photos} | state {100 * self.state_ok:3.0f}% false-move {self.false_move_s:4.0f} s | "
            f"steps {self.steps_found}/{self.steps_true} | "
            f"in r68 {100 * self.inside_r68:3.0f}% | azimuth {azimuth} | refused {self.refused}"
        )


def run(rendered, cfg: NavConfig):
    """The chain over a rendered scene: places every second, and each capture's place as its record would take it."""
    chain = Chain(cfg, 4096.0, 32.8)
    latency_s = cfg.fuse["fix_latency_ms"] / 1000.0
    fixes = sorted(rendered.fixes, key=lambda f: f.t_s)
    pending = sorted(rendered.captures)
    places, photos = [], []
    at, next_s = 0, 0.0
    for i, t_s in enumerate(rendered.t):
        while at < len(fixes) and fixes[at].t_s + latency_s <= t_s:
            chain.fix(fixes[at])
            at += 1
        chain.imu(float(t_s), rendered.accel[i], rendered.gyro[i])
        if t_s >= next_s:
            places.append((i, chain.place(float(t_s))))
            next_s = t_s + SAMPLE_EVERY_S
        while pending and t_s >= pending[0] + RECORD_DELAY_S:
            shot = pending.pop(0)
            photos.append((round((shot * 100)), chain.place_at(shot)))
    return chain, places, photos


def _error(rendered, i: int, place) -> float:
    east, north = rendered.plane.to_plane(place.lat_e7, place.lon_e7)
    return math.hypot(east - rendered.east[i], north - rendered.north[i])


def score(scene, rendered, cfg: NavConfig) -> SceneScore:
    chain, places, photos = run(rendered, cfg)
    errors, inside, matches, azimuths = [], [], [], []
    false_move = 0.0
    for i, place in places:
        truth = Motion(int(rendered.motion[i]))
        resting = (Motion.STILL, Motion.STAND)
        same = place.motion == truth or (truth in resting and place.motion in resting)
        matches.append(same)
        if truth in (Motion.STILL, Motion.STAND) and place.motion in MOVING:
            false_move += SAMPLE_EVERY_S
        if not place.has_fix:
            continue
        error = _error(rendered, i, place)
        errors.append(error)
        inside.append(error <= place.accuracy_m)
        if place.azimuth_deg is not None:
            azimuths.append(abs((place.azimuth_deg - rendered.azimuth_deg[i] + 180.0) % 360.0 - 180.0))
    photo_errors = [_error(rendered, i, p) for i, p in photos if p is not None and p.has_fix]
    return SceneScore(
        name=scene.name,
        p68_m=float(np.percentile(errors, 68)) if errors else math.nan,
        p95_m=float(np.percentile(errors, 95)) if errors else math.nan,
        max_m=float(np.max(errors)) if errors else math.nan,
        photo_m=photo_errors,
        state_ok=float(np.mean(matches)) if matches else math.nan,
        false_move_s=false_move,
        steps_found=chain.step_count,
        steps_true=rendered.steps,
        inside_r68=float(np.mean(inside)) if inside else math.nan,
        azimuth_p68_deg=float(np.percentile(azimuths, 68)) if azimuths else None,
        refused=chain.fuse.refused,
    )
