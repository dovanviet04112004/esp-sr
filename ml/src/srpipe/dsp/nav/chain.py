"""The whole of dsp_nav as the board runs it (KEHOACH 3.20): IMU samples through the attitude and the step detector,
the motion state every tick, and the EKF fed in time order a fixed lag behind, so that each RMC lands at its own time.
The place "now" is the lagged state moved on by the newer ticks and steps; a capture's place comes from the lagged
history, and each stop closes on the lagged place that holds every fix of it.
"""

from __future__ import annotations

import copy
import math
from collections import deque
from dataclasses import dataclass

import numpy as np

from srpipe.dsp.nav import NavConfig
from srpipe.dsp.nav.attitude import Attitude, camera_angles
from srpipe.dsp.nav.fuse import BE, BN, DEL, PSI, Fix, Fuse, Plane, wrap
from srpipe.dsp.nav.steps import FixView, Motion, MotionState, Step, Steps

DEG = math.pi / 180.0
TICK, STEP, GAP, LOST, FIX = range(5)  # events of one time process in this order
RESTING = (Motion.STILL, Motion.STAND)


@dataclass(frozen=True)
class Place:
    """What up/sensors' place block reports at one moment."""

    t_s: float
    has_fix: bool
    lat_e7: int
    lon_e7: int
    accuracy_m: float
    source: str  # FUSED, STEPS
    motion: Motion | None  # None while the IMU is lost
    steps: int
    still_s: float | None
    course_deg: float | None
    course_acc_deg: float | None
    pitch_deg: float
    roll_deg: float
    azimuth_deg: float | None
    azimuth_acc_deg: float | None
    alt_m: float | None
    alt_acc_m: float | None


@dataclass(frozen=True)
class Stop:
    """One stretch of STILL or STAND on the lagged clock and the place it closed on."""

    start_s: float
    end_s: float
    place: Place


class Chain:
    """dsp_nav from raw IMU counts and fixes; call imu() per sample and fix() per RMC, in the order they were heard."""

    def __init__(self, cfg: NavConfig, accel_lsb_per_g: float, gyro_lsb_per_dps: float) -> None:
        self.cfg = cfg
        self.att = Attitude(cfg, accel_lsb_per_g, gyro_lsb_per_dps)
        self.steps = Steps(cfg)
        self.motion = MotionState(cfg)
        self.fuse = Fuse(cfg)
        f = cfg.fuse
        self.lag_s = f["lag_ms"] / 1000.0
        self.tick_s = cfg.tick_ms / 1000.0
        self.sample_s = 1.0 / cfg.rate_hz
        self.fused_s = float(f["fused_s"])
        self.stand_s = float(cfg.motion["stand_s"])
        self.lost_m = float(f["lost_m"])
        self.lost_s = float(f["lost_s"])
        self.pitch_max = float(cfg.camera["pitch_max_deg"])
        self.azimuth_sigma_max = float(cfg.camera["azimuth_sigma_max_deg"])
        self.camera_axis = np.array(cfg.camera["axis"], dtype=np.float32)
        self.camera_up = np.array(cfg.camera["up"], dtype=np.float32)
        self.events: list[tuple[float, int, int, object]] = []
        self.serial = 0
        self.tick_from: float | None = None
        self.tick_yaw = 0.0
        self.tick_still = True
        self.tick_clipped = 0
        self.state: Motion | None = Motion.STILL
        self.state_since = 0.0
        self.step_count = 0
        self.step_times: list[float] = []
        self.timeline: list[tuple[float, Motion | None]] = []
        self.last_imu_s: float | None = None
        self.imu_lost = False
        self.lagged_s = -math.inf
        self.lagged_state: Motion | None = Motion.STILL
        kept = round(f["history_s"] / self.tick_s) + 1
        self.history: deque[tuple[float, Place]] = deque(maxlen=kept)
        self.lagged_history: deque[tuple[float, Place]] = deque(maxlen=kept)
        self.stops: list[Stop] = []
        self.rest_from: float | None = None
        self.last_lagged: Place | None = None
        self.up = np.array([0.0, 0.0, 1.0], dtype=np.float32)
        self.motion_plane: Plane | None = None
        self.last_step_speed: float | None = None

    def _push(self, t_s: float, kind: int, payload: object) -> None:
        self.serial += 1
        self.events.append((t_s, kind, self.serial, payload))

    def _step(self, found: Step) -> None:
        self._push(found.t_s, STEP, found)
        self.step_count += 1
        self.step_times.append(found.t_s)

    def imu(self, t_s: float, accel: np.ndarray, gyro: np.ndarray, gap_before: bool = False) -> None:
        """One sample of the chip's counts at its time; gap_before when samples were lost right before it."""
        if self.imu_lost:
            self.imu_lost = False
            self.att.restart()
            self.steps.reset()
            self.motion.resume()
        elif gap_before and self.last_imu_s is not None:
            self.att.gap()
            for found in self.steps.gap(t_s):
                self._step(found)
            self._push(t_s, GAP, t_s - self.last_imu_s - self.sample_s)
        self.last_imu_s = t_s
        out = self.att.step(accel, gyro)
        self.up = out.up
        if self.tick_from is None:
            self.tick_from = self.state_since = t_s
        self.tick_yaw += float(out.yaw_rad)
        self.tick_still = self.tick_still and out.still
        self.tick_clipped += int(out.gyro_clipped)
        for found in self.steps.step(t_s, out.vertical_g, out.swing_dps, out.saturated):
            self._step(found)
        if t_s - self.tick_from >= self.tick_s - 1e-9:
            self._tick(t_s)

    def lost(self, t_s: float) -> None:
        """One tick with no IMU sample for nav.imu.fail_s: the place goes on from the fixes alone."""
        if not self.imu_lost:
            self.imu_lost = True
            self._push(t_s, LOST, None)
        if self.tick_from is None:
            self.tick_from = self.state_since = t_s
        self._tick(t_s)

    def _tick(self, t_s: float) -> None:
        state = None if self.imu_lost else self.motion.tick(t_s, self.steps, self.tick_still)
        if not self.timeline or state != self.timeline[-1][1]:
            self.timeline.append((t_s, state))
        if state != self.state:
            self.state, self.state_since = state, t_s
        stepping = t_s - self.steps.last_step_t < self.stand_s
        self._push(t_s, TICK, (t_s - self.tick_from, self.tick_yaw, state, self.tick_clipped, stepping))
        self.tick_from, self.tick_yaw, self.tick_still, self.tick_clipped = t_s, 0.0, True, 0
        self._settle(t_s - self.lag_s)
        place = self.place(t_s)
        self.history.append((t_s, place))

    def fix(self, fix: Fix) -> None:
        """One RMC with a fix that passed the GPS gates of §3.19, at its epoch."""
        if self.motion_plane is None:
            self.motion_plane = Plane(fix.lat_e7, fix.lon_e7)
        east, north = self.motion_plane.to_plane(fix.lat_e7, fix.lon_e7)
        self.motion.add_fix(FixView(fix.t_s, east, north, fix.speed_m_s, fix.course_deg))
        self._push(fix.t_s, FIX, fix)

    def _settle(self, until_s: float) -> None:
        self.events.sort(key=lambda e: (e[0], e[1], e[2]))
        while self.events and self.events[0][0] <= until_s:
            t_s, kind, _, payload = self.events.pop(0)
            self._apply(self.fuse, t_s, kind, payload, lagged=True)
            self.lagged_s = t_s
        if self.tick_from is None or until_s < self.state_since:
            return
        pitch, roll = self._angles_at(until_s)
        lagged = self._report(self.fuse, until_s, self.lagged_state, None, pitch, roll)
        self.lagged_history.append((until_s, lagged))
        resting = self.lagged_state in RESTING
        if resting and self.rest_from is None:
            self.rest_from = until_s
        elif not resting and self.rest_from is not None:
            self.stops.append(Stop(self.rest_from, until_s, self.last_lagged))
            self.rest_from = None
        self.last_lagged = lagged

    def finish(self, t_s: float) -> None:
        """The end of the data: every event into the filter, and an open stop closed."""
        self._settle(t_s)
        if self.rest_from is not None and self.last_lagged is not None:
            self.stops.append(Stop(self.rest_from, t_s, self.last_lagged))
            self.rest_from = None

    def _apply(self, fuse: Fuse, t_s: float, kind: int, payload: object, lagged: bool) -> None:
        if kind == TICK:
            dt, yaw, state, clipped, stepping = payload
            fuse.tick(dt, yaw, state, clipped, stepping)
            fuse.climb(dt, state)
            if lagged:
                self.lagged_state = state
        elif kind == STEP:
            step: Step = payload
            fuse.step(step.length_m)
            if lagged:
                self.last_step_speed = step.length_m * step.cadence_hz
        elif kind == GAP:
            fuse.gap(payload)
        elif kind == LOST:
            fuse.imu_lost()
        elif kind == FIX:
            fuse.fix(payload, self.lagged_state, self.last_step_speed)

    def place(self, now_s: float) -> Place:
        """The place now: the lagged state moved on by the ticks and steps since, never by fixes."""
        ahead = copy.deepcopy(self.fuse)
        for t_s, kind, _, payload in sorted(self.events, key=lambda e: (e[0], e[1], e[2])):
            if kind != FIX and t_s <= now_s:
                self._apply(ahead, t_s, kind, payload, lagged=False)
        pitch, roll = camera_angles(self.up, self.camera_axis, self.camera_up)
        return self._report(ahead, now_s, self.state, self.state_since, float(pitch), float(roll))

    def place_at(self, t_s: float) -> Place | None:
        """The place at t_s: the lagged history once t_s is past the lag, the closest kept moment; None before any."""
        kept = self.lagged_history if t_s <= self.lagged_s and self.lagged_history else self.history
        if not kept:
            return None
        return min(kept, key=lambda h: abs(h[0] - t_s))[1]

    def _angles_at(self, t_s: float) -> tuple[float, float]:
        if not self.history:
            pitch, roll = camera_angles(self.up, self.camera_axis, self.camera_up)
            return float(pitch), float(roll)
        then = min(self.history, key=lambda h: abs(h[0] - t_s))[1]
        return then.pitch_deg, then.roll_deg

    def _report(
        self, fuse: Fuse, now_s: float, motion: Motion | None, since_s: float | None, pitch: float, roll: float
    ) -> Place:
        placed = fuse.placed and fuse.last_kept_s is not None
        accuracy = fuse.accuracy_m() if placed else math.inf
        has_fix = placed and accuracy <= self.lost_m and now_s - fuse.last_kept_s <= self.lost_s
        lat, lon = fuse.degrees() if placed else (0, 0)
        course = azimuth = course_acc = azimuth_acc = None
        if fuse.heading_known:
            cov = fuse.cov
            course_var = float(cov[PSI, PSI] + cov[DEL, DEL] - 2 * cov[PSI, DEL])
            course = math.degrees(wrap(float(fuse.x[PSI] - fuse.x[DEL]))) % 360.0
            course_acc = math.degrees(math.sqrt(max(course_var, 0.0)))
            azimuth_sigma = math.degrees(math.sqrt(max(float(cov[PSI, PSI]), 0.0)))
            if abs(pitch) <= self.pitch_max and azimuth_sigma <= self.azimuth_sigma_max:
                azimuth = math.degrees(wrap(float(fuse.x[PSI]))) % 360.0
                azimuth_acc = azimuth_sigma
        still = motion in RESTING and since_s is not None
        alt_known = fuse.alt_var >= 0
        return Place(
            t_s=now_s,
            has_fix=has_fix,
            lat_e7=lat,
            lon_e7=lon,
            accuracy_m=accuracy,
            source="FUSED" if placed and now_s - fuse.last_kept_s <= self.fused_s else "STEPS",
            motion=motion,
            steps=self.step_count,
            still_s=now_s - since_s if still else None,
            course_deg=course,
            course_acc_deg=course_acc,
            pitch_deg=pitch,
            roll_deg=roll,
            azimuth_deg=azimuth,
            azimuth_acc_deg=azimuth_acc,
            alt_m=float(fuse.alt) if alt_known else None,
            alt_acc_m=math.sqrt(float(fuse.alt_var)) if alt_known else None,
        )

    def gps_bias_m(self) -> tuple[float, float]:
        """The slow GPS error the filter holds now, east and north, for looking into a run."""
        return float(self.fuse.x[BE]), float(self.fuse.x[BN])
