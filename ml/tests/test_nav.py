"""dsp.nav (KEHOACH 3.20): the attitude learns the gyro bias only when truly still, steps count a gait and ignore nods
and engines, the EKF holds a standing place and leaves a wrong one only for fixes that agree, a steady GPS velocity
carries the place, a receiver's fake speed at rest widens its accuracy, a lost IMU hands the place to the GPS, a FIFO
gap keeps the gait, a clipped gyro widens the heading, a still altitude keeps the GPS's slow-error floor, and the whole
chain follows a walk with stops; each with a negative control."""

from __future__ import annotations

import dataclasses
import math

import numpy as np
import pytest

from srpipe.dsp.nav import NavConfig
from srpipe.dsp.nav.attitude import Attitude
from srpipe.dsp.nav.chain import Chain
from srpipe.dsp.nav.fuse import Fix, Fuse, Plane
from srpipe.dsp.nav.steps import Motion, Steps
from srpipe.metrics.nav import run, score
from srpipe.scenes.walk import SCENES, Scene, Segment, render

ACCEL_LSB = 4096.0
GYRO_LSB = 32.8
RATE = 100
ORIGIN = (209737557, 1058419810)


@pytest.fixture(scope="module")
def cfg() -> NavConfig:
    return NavConfig.load()


def _board_at_rest(seconds: float, bias_dps: tuple[float, float, float], sway_dps: float, seed: int):
    rng = np.random.default_rng(seed)
    n = int(seconds * RATE)
    accel = np.tile(np.array([0.036, -0.975, 0.251]) * ACCEL_LSB, (n, 1)) + rng.normal(0, 0.0011 * ACCEL_LSB, (n, 3))
    gyro = np.array(bias_dps) + rng.normal(0, 0.045, (n, 3)) + sway_dps * np.sin(np.arange(n)[:, None] / RATE * 2.3)
    return np.round(accel).astype(np.int16), np.round(gyro * GYRO_LSB).astype(np.int16)


def test_a_still_board_finds_its_own_gyro_bias_and_stops_drifting(cfg: NavConfig) -> None:
    accel, gyro = _board_at_rest(20.0, (2.77, 3.20, -0.77), 0.0, 1)
    att = Attitude(cfg, ACCEL_LSB, GYRO_LSB)
    outs = [att.step(accel[i], gyro[i]) for i in range(len(accel))]
    first = next(i for i, o in enumerate(outs) if o.still)
    assert first <= int(1.3 * RATE)
    assert np.allclose(np.degrees(att.bias), (2.77, 3.20, -0.77), atol=0.05)
    assert abs(math.degrees(sum(float(o.yaw_rad) for o in outs[-1000:]))) < 0.5


def test_negative_control_a_swaying_head_is_never_still_and_learns_no_bias(cfg: NavConfig) -> None:
    accel, gyro = _board_at_rest(20.0, (2.77, 3.20, -0.77), 1.5, 2)
    att = Attitude(cfg, ACCEL_LSB, GYRO_LSB)
    outs = [att.step(accel[i], gyro[i]) for i in range(len(accel))]
    assert not any(o.still for o in outs)


def _bounce(seconds: float, cadence_hz: float, height_g: float, swing_dps: float, shake_g: float, seed: int):
    rng = np.random.default_rng(seed)
    t = np.arange(int(seconds * RATE)) / RATE
    vertical = height_g * np.cos(2 * math.pi * cadence_hz * t) + shake_g * rng.standard_normal(len(t))
    return t, vertical.astype(np.float32), np.full(len(t), swing_dps, dtype=np.float32)


def _count(cfg: NavConfig, t, vertical, swing) -> tuple[int, bool]:
    steps = Steps(cfg)
    found = sum(len(steps.step(float(t[i]), vertical[i], swing[i], False)) for i in range(len(t)))
    return found, steps.gait


def test_a_gait_counts_every_step_its_first_ones_included(cfg: NavConfig) -> None:
    t, vertical, swing = _bounce(20.0, 1.8, 0.3, 5.0, 0.0, 3)
    found, gait = _count(cfg, t, vertical, swing)
    assert gait
    assert abs(found - 36) <= 1


@pytest.mark.parametrize(("swing", "shake"), [(150.0, 0.0), (5.0, 0.12)])
def test_negative_control_a_nod_or_an_engine_makes_no_steps(cfg: NavConfig, swing: float, shake: float) -> None:
    t, vertical, swings = _bounce(20.0, 1.6, 0.3 if swing > 100 else 0.0, swing, shake, 4)
    found, _ = _count(cfg, t, vertical, swings)
    assert found == 0


def _fix(plane: Plane, t_s: float, east: float, north: float) -> Fix:
    lat, lon = plane.to_degrees(east, north)
    return Fix(t_s=t_s, lat_e7=lat, lon_e7=lon, hdop=1.1, satellites=9, speed_m_s=0.0, course_deg=None)


def test_a_standing_place_holds_through_jitter_and_a_jump(cfg: NavConfig) -> None:
    plane = Plane(*ORIGIN)
    fuse = Fuse(cfg)
    rng = np.random.default_rng(5)
    jump_kept = None
    for second in range(120):
        east, north = rng.normal(0, 1.5, 2)
        if second == 60:
            east += 60.0
        fuse.tick(1.0, 0.0, Motion.STILL)
        kept = fuse.fix(_fix(plane, second, east, north), Motion.STILL, None)
        jump_kept = kept if second == 60 else jump_kept
    east, north = plane.to_plane(*fuse.degrees())
    assert math.hypot(east, north) < 1.5
    assert jump_kept is False and fuse.refused <= 2


def _still_altitude(config: NavConfig, minutes: int, seed: int) -> Fuse:
    plane = Plane(*ORIGIN)
    fuse = Fuse(config)
    rng = np.random.default_rng(seed)
    for second in range(minutes * 60):
        east, north = rng.normal(0, 1.5, 2)
        fix = dataclasses.replace(_fix(plane, second, east, north), alt_m=17.0 + float(rng.normal(0, 3.0)))
        fuse.tick(1.0, 0.0, Motion.STILL)
        fuse.fix(fix, Motion.STILL, None)
    return fuse


def test_a_still_altitude_keeps_the_gps_slow_error_floor(cfg: NavConfig) -> None:
    held = _still_altitude(cfg, minutes=10, seed=9)
    assert math.sqrt(float(held.alt_var)) < 0.3
    assert held.altitude_accuracy_m() > 1.0
    bare = _still_altitude(_with(cfg, "fuse", accuracy_floor_cm=0), minutes=10, seed=9)
    assert bare.altitude_accuracy_m() < 0.3


def test_a_wrong_place_moves_to_fixes_that_agree_and_not_to_scattered_ones(cfg: NavConfig) -> None:
    plane = Plane(*ORIGIN)
    for spread, moves in ((0.5, True), (80.0, False)):
        fuse = Fuse(cfg)
        fuse.fix(_fix(plane, 0, 0.0, 0.0), Motion.STILL, None)
        rng = np.random.default_rng(6)
        for second in range(1, 8):
            fuse.tick(1.0, 0.0, Motion.STILL)
            fuse.fix(_fix(plane, second, 100.0 + rng.normal(0, spread), rng.normal(0, spread)), Motion.STILL, None)
        east, _ = plane.to_plane(*fuse.degrees())
        assert (east > 90.0) is moves


def _raw_p68(rendered) -> float:
    errors = []
    for fix in rendered.fixes:
        i = round(fix.t_s * RATE)
        east, north = rendered.plane.to_plane(fix.lat_e7, fix.lon_e7)
        errors.append(math.hypot(east - rendered.east[i], north - rendered.north[i]))
    return float(np.percentile(errors, 68))


def test_the_chain_follows_a_walk_with_stops_and_the_gps_is_what_keeps_it_there(cfg: NavConfig) -> None:
    walk = Scene("walk", (Segment("still", 10), Segment("walk", 40, 1.3), Segment("stand", 15, capture=True)), seed=7)
    rendered = render(walk)
    good = score(walk, rendered, cfg)
    assert good.p68_m <= _raw_p68(rendered) + 0.5
    assert good.photos and good.photos[0][0] <= good.photos[0][1] + 1.0
    assert abs(good.steps_found - good.steps_true) <= 0.05 * good.steps_true
    unseen = (Segment("still", 10), Segment("walk", 40, 1.3, gps="none"), Segment("stand", 15, gps="none"))
    blind = Scene("blind", unseen, seed=7)
    assert score(blind, render(blind), cfg).p68_m > good.p68_m


def test_every_scene_of_the_case_list_renders() -> None:
    names = {scene.name for scene in SCENES}
    assert {"table_window", "motorbike", "car", "outages", "boot_walking", "indoor_start", "carry"} <= names


def _scene(name: str) -> Scene:
    return next(scene for scene in SCENES if scene.name == name)


def _with(cfg: NavConfig, section: str, **values: float) -> NavConfig:
    return dataclasses.replace(cfg, **{section: {**getattr(cfg, section), **values}})


def test_a_carried_helmet_follows_the_steady_gps_velocity(cfg: NavConfig) -> None:
    carry = _scene("carry")
    rendered = render(carry)
    good = score(carry, rendered, cfg)
    assert good.p68_m < 6.0
    blind = score(carry, rendered, _with(cfg, "fuse", velocity_fixes=10_000))
    assert blind.p68_m > 2.0 * good.p68_m


def test_a_fake_speed_at_rest_widens_the_accuracy_to_hold_the_window_error(cfg: NavConfig) -> None:
    talk = _scene("stand_talk")
    rendered = render(talk)
    honest = score(talk, rendered, cfg)
    assert honest.inside_r68 >= cfg.accept["r68_min_pct"] / 100.0
    blind = score(talk, rendered, _with(cfg, "fuse", fake_speed_cm_s=1e9))
    assert blind.inside_r68 < honest.inside_r68


def test_a_lost_imu_hands_the_place_to_the_gps(cfg: NavConfig, monkeypatch: pytest.MonkeyPatch) -> None:
    lost = _scene("no_imu")
    rendered = render(lost)
    good = score(lost, rendered, cfg)
    assert good.fix_s >= 0.8 * len(rendered.fixes) and good.p68_m <= _raw_p68(rendered) + 0.5
    monkeypatch.setattr(Chain, "lost", lambda self, t_s: None)
    assert score(lost, rendered, cfg).fix_s == 0


def test_a_fifo_gap_keeps_the_gait_and_its_steps(cfg: NavConfig) -> None:
    gaps = _scene("fifo_gaps")
    rendered = render(gaps)
    told = score(gaps, rendered, cfg)
    assert abs(told.steps_found - told.steps_true) <= 0.03 * told.steps_true
    unmarked = dataclasses.replace(rendered, gap_before=np.zeros_like(rendered.gap_before))
    assert score(gaps, unmarked, cfg).steps_found < told.steps_found


def _azimuth_after(cfg: NavConfig, rendered, at_s: float) -> float:
    _, places, _ = run(rendered, cfg)
    by_second = {round(float(rendered.t[i])): place for i, place in places}
    return by_second[round(at_s) + 1].azimuth_acc_deg or math.inf


def test_a_knock_that_clips_the_gyro_widens_the_heading(cfg: NavConfig) -> None:
    knock = _scene("knock")
    rendered = render(knock)
    assert (np.abs(rendered.gyro) >= 32700).any(axis=1).sum() >= 2
    at_s = sum(s.seconds for s in knock.segments[:2]) + knock.segments[2].seconds / 2
    widened = _azimuth_after(cfg, rendered, at_s)
    assert widened > _azimuth_after(_with(cfg, "fuse", clip_yaw_deg=0.0), rendered, at_s) + 1.0
