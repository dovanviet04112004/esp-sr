"""Steps and the wearer's motion state for dsp_nav (KEHOACH 3.20). float32 like firmware/components/dsp_nav/src/steps.c.

Steps come from the head's vertical acceleration through a band-pass, a peak followed by a valley, a nod test and a
gait made of evenly spaced steps. The motion state then reads that gait, the attitude's stillness and the GPS fixes.
"""

from __future__ import annotations

import enum
import math
from collections import deque
from dataclasses import dataclass
from itertools import pairwise

import numpy as np

from srpipe.dsp.nav import NavConfig

f32 = np.float32
G_PER_MG = f32(0.001)
CM_PER_M = 100.0


class Motion(enum.IntEnum):
    """The wearer's state; the order is the contract's enum."""

    STILL = 0
    STAND = 1
    WALK = 2
    RUN = 3
    RIDE = 4
    MOVE = 5


@dataclass(frozen=True)
class Step:
    """One step of a gait: when its peak came and its length from the cadence, before the wearer's own scale."""

    t_s: float
    length_m: float
    cadence_hz: float


def _alpha(rate_hz: float, cutoff_hz: float) -> np.float32:
    x = 2.0 * math.pi * cutoff_hz / rate_hz
    return f32(x / (1.0 + x))


class Steps:
    """The step detector, one IMU sample at a time."""

    def __init__(self, cfg: NavConfig) -> None:
        s = cfg.steps
        self.dt = 1.0 / cfg.rate_hz
        self.alpha_low = _alpha(cfg.rate_hz, s["band_low_hz"])
        self.alpha_high = _alpha(cfg.rate_hz, s["band_high_hz"])
        self.peak_min = f32(s["peak_min_mg"]) * G_PER_MG
        self.peak_share = f32(s["peak_share"])
        self.valley = f32(s["valley_mg"]) * G_PER_MG
        self.interval_min = s["interval_min_ms"] / 1000.0
        self.interval_max = s["interval_max_ms"] / 1000.0
        self.nod_max = f32(s["nod_max"])
        self.rough_max = f32(s["rough_max_mg"]) * G_PER_MG
        self.alpha_rough = _alpha(cfg.rate_hz, 1.0)
        self.confirm = int(s["confirm"])
        self.cv_max = float(s["cv_max"])
        self.len_base = s["len_base_cm"] / CM_PER_M
        self.len_per_hz = s["len_per_hz_cm"] / CM_PER_M
        self.reset()

    def reset(self) -> None:
        """Forget every sample and step: the IMU starts again."""
        self.rough_sq = f32(0.0)
        self.last1 = f32(0.0)
        self.last2 = f32(0.0)
        self.restart = True
        self.slow = f32(0.0)
        self.low1 = f32(0.0)
        self.low2 = f32(0.0)
        self.prev = f32(0.0)
        self.rising = False
        self.peak_t = 0.0
        self.peak = f32(0.0)
        self.seeking_valley = False
        self.swing_sq = f32(0.0)
        self.bounce_sq = f32(0.0)
        self.cycle_n = 0
        self.height = self.peak_min / self.peak_share
        self.chain: deque[float] = deque(maxlen=self.confirm)
        self.gait = False
        self.last_step_t = -1e9
        self.cadence = 0.0

    def _intervals(self) -> list[float]:
        times = list(self.chain)
        return [b - a for a, b in pairwise(times)]

    def _even(self) -> bool:
        gaps = self._intervals()
        if len(gaps) < self.confirm - 1:
            return False
        # Plain running sums in order: Python's sum() compensates, steps.c does not.
        total = 0.0
        for g in gaps:
            total += g
        mean = total / len(gaps)
        square = 0.0
        for g in gaps:
            square += (g - mean) * (g - mean)
        spread = math.sqrt(square / len(gaps))
        return mean > 0 and spread / mean < self.cv_max

    def _accept(self, t_s: float) -> list[Step]:
        if self.chain and t_s - self.chain[-1] > self.interval_max:
            self.chain.clear()
            self.gait = False
        if self.chain and t_s - self.chain[-1] < self.interval_min:
            return []
        self.chain.append(t_s)
        self.last_step_t = t_s
        gaps = self._intervals()
        if gaps:
            self.cadence = 1.0 / sorted(gaps)[len(gaps) // 2]
        if not self.gait:
            if len(self.chain) < self.confirm or not self._even():
                return []
            # The gait is confirmed: its first steps count from when they came.
            self.gait = True
            return [Step(t, self.len_base + self.len_per_hz * self.cadence, self.cadence) for t in self.chain]
        return [Step(t_s, self.len_base + self.len_per_hz * self.cadence, self.cadence)]

    def gap(self, t_s: float) -> list[Step]:
        """Samples were lost before t_s: the filters start over, and a gait that outlives the gap keeps its rhythm."""
        self.restart = True
        self.seeking_valley = False
        if not self.gait or self.cadence <= 0 or t_s - self.last_step_t >= self.gait_gap():
            return []
        length = self.len_base + self.len_per_hz * self.cadence
        missed = math.ceil((t_s - self.last_step_t) * self.cadence) - 1
        found = [Step(self.last_step_t + (k + 1) / self.cadence, length, self.cadence) for k in range(missed)]
        if found:
            self.last_step_t = found[-1].t_s
            self.chain.append(self.last_step_t)
        return found

    def step(self, t_s: float, vertical_g: np.float32, swing_dps: np.float32, saturated: bool) -> list[Step]:
        """Take one sample; the steps it completes, the gait's first ones all at once when it is confirmed."""
        if saturated:
            return []
        if self.restart:
            self.restart = False
            self.slow = vertical_g
            self.low1 = self.low2 = self.prev = f32(0.0)
            self.last1 = self.last2 = vertical_g
            self.rising = False
        self.slow = self.slow + self.alpha_low * (vertical_g - self.slow)
        self.low1 = self.low1 + self.alpha_high * ((vertical_g - self.slow) - self.low1)
        self.low2 = self.low2 + self.alpha_high * (self.low1 - self.low2)
        x = self.low2
        # The second difference all but drops a gait's slow swing and keeps an engine's or a road's shaking.
        shake = vertical_g - f32(2.0) * self.last1 + self.last2
        self.last2, self.last1 = self.last1, vertical_g
        self.rough_sq = self.rough_sq + self.alpha_rough * (shake * shake - self.rough_sq)
        found: list[Step] = []
        if self.seeking_valley:
            self.swing_sq = self.swing_sq + swing_dps * swing_dps
            self.bounce_sq = self.bounce_sq + x * x
            self.cycle_n += 1
            if x < -self.valley:
                self.seeking_valley = False
                nod = np.sqrt(self.swing_sq / self.cycle_n, dtype=f32) / max(
                    np.sqrt(self.bounce_sq / self.cycle_n, dtype=f32), f32(1e-4)
                )
                # A nod swings the head; an engine shakes it above the gait's band: neither is a step.
                if nod <= self.nod_max and not self.rough():
                    self.height = self.height + f32(0.2) * (self.peak - self.height)
                    found = self._accept(self.peak_t)
            elif t_s - self.peak_t > self.interval_max:
                self.seeking_valley = False
        threshold = max(self.peak_min, self.peak_share * self.height)
        if not self.seeking_valley and self.rising and x < self.prev and self.prev > threshold:
            self.peak = self.prev
            self.peak_t = t_s - self.dt
            self.seeking_valley = True
            self.swing_sq = swing_dps * swing_dps
            self.bounce_sq = x * x
            self.cycle_n = 1
        self.rising = x > self.prev
        self.prev = x
        if self.gait and t_s - self.last_step_t > self.gait_gap():
            self.gait = False
            self.chain.clear()
        return found

    def rough(self) -> bool:
        """Whether the vertical shaking above the gait's band is a vehicle's."""
        return bool(np.sqrt(self.rough_sq, dtype=f32) > self.rough_max)

    def gait_gap(self) -> float:
        """How long without a step ends the gait: two of its own steps, never past interval_max."""
        return min(self.interval_max, 2.0 / self.cadence) if self.cadence > 0 else self.interval_max


@dataclass(frozen=True)
class FixView:
    """What the motion state reads of one GPS fix: its time, place on the plane, speed and course."""

    t_s: float
    east_m: float
    north_m: float
    speed_m_s: float | None
    course_deg: float | None


class MotionState:
    """The wearer's motion state, ticked every nav.tick_ms from the gait, the stillness and the latest fixes."""

    def __init__(self, cfg: NavConfig) -> None:
        m = cfg.motion
        self.run_hz = float(m["run_hz"])
        self.stand_s = float(m["stand_s"])
        self.ride_speed = m["ride_cm_s"] / CM_PER_M
        self.ride_s = float(m["ride_s"])
        self.ride_share = float(m["ride_share"])
        self.ride_course = float(m["ride_course_deg"])
        self.stride_max = m["stride_max_cm"] / CM_PER_M
        self.ride_end_s = float(m["ride_end_s"])
        self.move_m = float(m["move_m"])
        self.move_s = float(m["move_s"])
        self.move_speed = m["move_cm_s"] / CM_PER_M
        self.steady_fixes = int(cfg.fuse["velocity_fixes"])
        self.state = Motion.STILL
        self.fixes: deque[FixView] = deque()
        self.slow_since = None
        self.keep_s = max(self.ride_s, self.move_s, self.ride_end_s) + 1.0

    def resume(self) -> None:
        """The IMU is back after being lost: no gait seen yet, and not still until the attitude says so."""
        self.state = Motion.STAND
        self.slow_since = None

    def add_fix(self, fix: FixView) -> None:
        self.fixes.append(fix)
        while self.fixes and fix.t_s - self.fixes[0].t_s > self.keep_s:
            self.fixes.popleft()

    def _window(self, t_s: float, span_s: float) -> list[FixView]:
        return [f for f in self.fixes if t_s - f.t_s <= span_s]

    def _riding(self, t_s: float) -> bool:
        window = self._window(t_s, self.ride_s)
        speeds = sorted(f.speed_m_s for f in window if f.speed_m_s is not None)
        if len(window) < max(2, int(self.ride_s) - 1) or not speeds or speeds[len(speeds) // 2] < self.ride_speed:
            return False
        first, last = window[0], window[-1]
        span = last.t_s - first.t_s
        de, dn = last.east_m - first.east_m, last.north_m - first.north_m
        travelled = math.sqrt(de * de + dn * dn)
        if span <= 0 or travelled < self.ride_share * speeds[len(speeds) // 2] * span:
            return False
        bearing = math.degrees(math.atan2(de, dn)) % 360.0
        courses = [f.course_deg for f in window if f.course_deg is not None]
        if not courses:
            return False
        off = [abs((c - bearing + 180.0) % 360.0 - 180.0) for c in courses]
        return sorted(off)[len(off) // 2] <= self.ride_course

    def _moved(self, t_s: float, last_step_t: float) -> bool:
        # Distance walked inside the window is the wearer's own: only a window without steps can be a carry.
        if t_s - last_step_t < self.move_s or not self._steady(t_s, round(self.move_s) - 1):
            return False
        window = self._window(t_s, self.move_s)
        if len(window) < 6:
            return False
        third = len(window) // 3
        # Medians of each end, so one jump of the receiver never reads as a carry.
        head = (
            sorted(f.east_m for f in window[:third])[third // 2],
            sorted(f.north_m for f in window[:third])[third // 2],
        )
        tail = (
            sorted(f.east_m for f in window[-third:])[third // 2],
            sorted(f.north_m for f in window[-third:])[third // 2],
        )
        de, dn = tail[0] - head[0], tail[1] - head[1]
        travelled = math.sqrt(de * de + dn * dn)
        if travelled <= self.move_m:
            return False
        speeds = sorted(f.speed_m_s for f in window if f.speed_m_s is not None)
        if not speeds or speeds[len(speeds) // 2] < self.move_speed:
            return False
        # A window's fake speed claims more ground than the fixes cover; a carry covers what it claims.
        span = window[-third:][third // 2].t_s - window[:third][third // 2].t_s
        if travelled < self.ride_share * speeds[len(speeds) // 2] * span:
            return False
        bearing = math.degrees(math.atan2(de, dn)) % 360.0
        off = sorted(abs((f.course_deg - bearing + 180.0) % 360.0 - 180.0) for f in window if f.course_deg is not None)
        return bool(off) and off[len(off) // 2] <= self.ride_course

    def _steady(self, t_s: float, count: int) -> bool:
        # The last count fixes hold a walking speed or more on a course that bends smoothly: a carry, not a window.
        last = list(self.fixes)[-count:]
        if len(last) < count or t_s - last[0].t_s > count + 1:
            return False
        if any(f.speed_m_s is None or f.course_deg is None or f.speed_m_s < self.move_speed for f in last):
            return False
        bends = (abs((b.course_deg - a.course_deg + 180.0) % 360.0 - 180.0) for a, b in pairwise(last))
        return all(bend <= self.ride_course for bend in bends)

    def _gps_speed(self, t_s: float) -> float | None:
        speeds = sorted(f.speed_m_s for f in self._window(t_s, self.ride_s) if f.speed_m_s is not None)
        return speeds[len(speeds) // 2] if speeds else None

    def tick(self, t_s: float, steps: Steps, still: bool) -> Motion:
        """The state at t_s."""
        speed = self._gps_speed(t_s)
        gait = steps.gait and t_s - steps.last_step_t <= steps.gait_gap()
        shaking = gait and speed is not None and steps.cadence > 0 and speed / steps.cadence > self.stride_max
        if self.state == Motion.RIDE:
            # A ride ends on a gait that fits the speed, a still helmet, or once the GPS has been slow for ride_end_s.
            # No fix at all is a tunnel, not a stop: the ride goes on by its speed.
            slow = speed is not None and speed < self.ride_speed
            self.slow_since = (self.slow_since if self.slow_since is not None else t_s) if slow else None
            ended = self.slow_since is not None and (still or t_s - self.slow_since >= self.ride_end_s)
            if (gait and not shaking) or ended:
                self.state = Motion.STILL if still else Motion.STAND
                self.slow_since = None
            else:
                return self.state
        if gait and not shaking:
            self.state = Motion.RUN if steps.cadence >= self.run_hz else Motion.WALK
        elif (shaking or (not still and t_s - steps.last_step_t >= self.ride_s)) and self._riding(t_s):
            self.state = Motion.RIDE
            self.slow_since = None
        elif still:
            self.state = Motion.STILL
        elif t_s - steps.last_step_t >= self.stand_s:
            carrying = self.state == Motion.MOVE and self._steady(t_s, self.steady_fixes)
            self.state = Motion.MOVE if carrying or self._moved(t_s, steps.last_step_t) else Motion.STAND
        return self.state
