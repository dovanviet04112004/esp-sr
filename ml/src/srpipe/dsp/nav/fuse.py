"""The position EKF of dsp_nav (KEHOACH 3.20): nine states on the East-North tangent plane, moved by steps, heading
changes and the vehicle model, corrected by GPS fixes. float32 like firmware/components/dsp_nav/src/fuse.c; only the
conversion between degrees and the plane runs in double, once a fix.
"""

from __future__ import annotations

import math
from collections import deque
from dataclasses import dataclass

import numpy as np

from srpipe.dsp.nav import NavConfig
from srpipe.dsp.nav.steps import Motion

f32 = np.float32
E, N, PSI, DEL, S, V, BPSI, BE, BN = range(9)
STATES = 9
CM = 0.01
DEG = math.pi / 180.0
WGS84_A = 6378137.0
WGS84_E2 = 6.69437999014e-3
R68 = f32(1.5096)  # 68 % radius of a circular 2-D Gaussian, in sigmas
E7 = 1e7


def wrap(angle: float) -> float:
    """An angle in (-pi, pi]."""
    return (angle + math.pi) % (2.0 * math.pi) - math.pi


@dataclass(frozen=True)
class Fix:
    """One GPS fix as dsp_nav takes it: its epoch on esp_timer and what RMC and GGA said."""

    t_s: float
    lat_e7: int
    lon_e7: int
    hdop: float
    satellites: int
    speed_m_s: float | None = None
    course_deg: float | None = None
    alt_m: float | None = None


class Plane:
    """Degrees to metres on the tangent plane of an origin and back, WGS84 radii at the origin's latitude."""

    def __init__(self, lat_e7: int, lon_e7: int) -> None:
        self.lat0 = lat_e7 / E7
        self.lon0 = lon_e7 / E7
        s = math.sin(self.lat0 * DEG)
        w = 1.0 - WGS84_E2 * s * s
        self.m_per_deg_n = WGS84_A * (1.0 - WGS84_E2) / (w * math.sqrt(w)) * DEG
        self.m_per_deg_e = WGS84_A / math.sqrt(w) * math.cos(self.lat0 * DEG) * DEG

    def to_plane(self, lat_e7: int, lon_e7: int) -> tuple[float, float]:
        return (lon_e7 / E7 - self.lon0) * self.m_per_deg_e, (lat_e7 / E7 - self.lat0) * self.m_per_deg_n

    def to_degrees(self, east_m: float, north_m: float) -> tuple[int, int]:
        lat = self.lat0 + north_m / self.m_per_deg_n
        lon = self.lon0 + east_m / self.m_per_deg_e
        return round(lat * E7), round(lon * E7)


class Fuse:
    """The EKF; t_s is esp_timer in seconds throughout."""

    def __init__(self, cfg: NavConfig) -> None:
        f = cfg.fuse
        self.cfg = cfg
        self.step_len_sigma = f32(f["step_len_sigma_pct"] / 100.0)
        self.step_dir_sigma = f32(f["step_dir_sigma_deg"] * DEG)
        self.scale_rw = f32(f["scale_rw_pct"] / 100.0)
        self.nis_alpha = f32(f["nis_alpha"])
        self.nis_scale_min = f32(f["nis_scale_min"])
        self.nis_scale_max = f32(f["nis_scale_max"])
        self.fake_speed = f32(f["fake_speed_cm_s"] * CM)
        self.steady_deg = float(cfg.motion["ride_course_deg"])
        self.steady_speed = cfg.motion["move_cm_s"] * CM
        self.velocity_s = float(f["fused_s"])
        self.settle_s = float(cfg.motion["stand_s"])
        self.gap_yaw = f32(f["gap_yaw_dps"] * DEG)
        self.clip_yaw = f32(f["clip_yaw_deg"] * DEG)
        self.ride_speed = cfg.motion["ride_cm_s"] * CM
        self.yaw_rw = f32(f["yaw_rw_dps"] * DEG)
        self.yaw_bias_rw = f32(f["yaw_bias_rw_dps"] * DEG)
        self.yaw_bias_sigma0 = f32(f["yaw_bias_sigma0_dps"] * DEG)
        self.yaw_bias_still = f32(f["yaw_bias_still_dps"] * DEG)
        self.head_tau = float(f["head_tau_s"])
        self.head_sigma = f32(f["head_sigma_deg"] * DEG)
        self.ride_accel = f32(f["ride_accel_cm_s2"] * CM)
        self.move_speed = f32(f["move_speed_cm_s"] * CM)
        self.accuracy_floor = f32(f["accuracy_floor_cm"] * CM)
        self.last_hdop = f32(1.0)
        self.last_speed = 0.0
        self.stand_drift = f32(f["stand_drift_cm_s"] * CM)
        self.bias_tau = float(f["gps_bias_tau_s"])
        self.bias_sigma = f32(f["gps_bias_sigma_cm"] * CM)
        self.white = f32(f["gps_white_cm"] * CM)
        self.white_min = f32(f["gps_white_min_cm"] * CM)
        self.course_min = f["course_min_cm_s"] * CM
        self.speed_sigma = f32(f["speed_sigma_cm_s"] * CM)
        self.course_sigma_min = f["course_sigma_min_deg"] * DEG
        self.course_sigma_max = f["course_sigma_max_deg"] * DEG
        self.gate2 = f32(f["gate_chi2_e1"] / 10.0)
        self.gate1 = f32(f["gate1_chi2_e1"] / 10.0)
        self.reinit_count = int(f["reinit_count"])
        self.reinit_s = float(f["reinit_s"])
        self.origin_m = float(f["origin_km"]) * 1000.0
        self.alt_factor = f32(f["alt_sigma_factor_e1"] / 10.0)
        self.scale_min = f32(cfg.steps["scale_min"])
        self.scale_max = f32(cfg.steps["scale_max"])
        self.x = np.zeros(STATES, dtype=f32)
        self.x[S] = f32(1.0)
        self.cov = np.zeros((STATES, STATES), dtype=f32)
        self.plane: Plane | None = None
        self.heading_known = False
        self.last_kept_s: float | None = None
        self.rejected: list[tuple[float, float, float]] = []
        self.kept = 0
        self.refused = 0
        self.alt = f32(0.0)
        self.alt_var = f32(-1.0)
        self.nis = f32(2.0)  # running mean NIS of the fixes; 2 for a 2-D fit
        self.speed_known = False
        self.gps_scale = f32(1.0)
        self.fake_sq = f32(0.0)
        self.slow_scale = f32(1.0)
        self.rest_s = 0.0
        self.recent: deque[tuple[float, float | None, float | None]] = deque(maxlen=int(f["velocity_fixes"]))
        self.velocity: tuple[float, float] | None = None
        self.velocity_age = 0.0

    @property
    def placed(self) -> bool:
        return self.plane is not None

    def _start(self, fix: Fix, sigma: np.float32) -> None:
        self.plane = Plane(fix.lat_e7, fix.lon_e7)
        self.x[:] = f32(0.0)
        self.x[S] = f32(1.0)
        self.cov[:, :] = f32(0.0)
        bias_var = self.bias_sigma * self.bias_sigma
        for at, b in ((E, BE), (N, BN)):
            # The fix holds place plus slow error: neither alone is known yet.
            self.cov[at, at] = sigma * sigma + bias_var
            self.cov[b, b] = bias_var
            self.cov[at, b] = self.cov[b, at] = -bias_var
        self.cov[PSI, PSI] = f32(math.pi * math.pi)
        self.cov[DEL, DEL] = self.head_sigma * self.head_sigma
        self.cov[S, S] = f32(0.15 * 0.15)
        self.cov[V, V] = f32(1.0)
        self.cov[BPSI, BPSI] = self.yaw_bias_sigma0 * self.yaw_bias_sigma0

    def _propagate(self, jac: np.ndarray, noise: np.ndarray) -> None:
        self.cov = (jac @ self.cov @ jac.T + noise).astype(f32)
        self.cov = ((self.cov + self.cov.T) * f32(0.5)).astype(f32)

    def _carried_by(self, motion: Motion | None) -> tuple[float, float] | None:
        # A carry, a lost IMU, or a vehicle pulling away ahead of RIDE move with the receiver's own velocity.
        return self.velocity if motion in (Motion.MOVE, Motion.STAND, None) else None

    def tick(self, dt: float, dpsi: float, motion: Motion | None, clipped: int = 0, stepping: bool = False) -> None:
        """Move time on by dt: the heading by the gyro's dpsi, the slow states, and the place by the motion's model.

        motion is None while the IMU is lost; clipped counts the gyro samples that hit full scale; stepping says a step
        came within nav.motion.stand_s, gait or not.
        """
        self.velocity_age += dt
        if self.velocity_age > self.velocity_s:
            self.velocity = None
        resting = motion in (Motion.STILL, Motion.STAND) and not stepping
        self.rest_s = self.rest_s + dt if resting else 0.0
        if motion not in (Motion.STILL, Motion.STAND):
            self.fake_sq = self.fake_sq * f32(math.exp(-dt / self.bias_tau))
        if not self.placed:
            return
        dt32 = f32(dt)
        if motion == Motion.STILL:
            # Still, the attitude learns the whole gyro bias: none is left about the vertical but its learning error.
            self.x[BPSI] = f32(0.0)
            self.cov[BPSI, :] = self.cov[:, BPSI] = f32(0.0)
            self.cov[BPSI, BPSI] = self.yaw_bias_still * self.yaw_bias_still
        jac = np.eye(STATES, dtype=f32)
        noise = np.zeros((STATES, STATES), dtype=f32)
        self.x[PSI] = f32(wrap(float(self.x[PSI] + f32(dpsi) - self.x[BPSI] * dt32)))
        jac[PSI, BPSI] = -dt32
        turn = self.yaw_rw * self.yaw_rw * dt32 + f32(clipped) * self.clip_yaw * self.clip_yaw
        noise[BPSI, BPSI] = self.yaw_bias_rw * self.yaw_bias_rw * dt32
        head = f32(math.exp(-dt / self.head_tau))
        # The gyro's turn is the head's first: a glance returns inside the offset, a real turn hands over to the walk.
        self.x[DEL] = (self.x[DEL] + f32(dpsi) - self.x[BPSI] * dt32) * head
        jac[DEL, DEL] = head
        jac[DEL, BPSI] = -dt32 * head
        noise[PSI, PSI] = turn
        noise[PSI, DEL] = noise[DEL, PSI] = turn * head
        noise[DEL, DEL] = self.head_sigma * self.head_sigma * (f32(1.0) - head * head) + turn * head * head
        slow = f32(math.exp(-dt / self.bias_tau))
        for b in (BE, BN):
            self.x[b] = self.x[b] * slow
            jac[b, b] = slow
            noise[b, b] = self.slow_scale * self.bias_sigma * self.bias_sigma * (f32(1.0) - slow * slow)
        if motion == Motion.RIDE:
            theta = float(self.x[PSI] - self.x[DEL])
            v = float(self.x[V])
            sin_t, cos_t = f32(math.sin(theta)), f32(math.cos(theta))
            self.x[E] = self.x[E] + f32(v) * dt32 * sin_t
            self.x[N] = self.x[N] + f32(v) * dt32 * cos_t
            jac[E, PSI], jac[E, DEL], jac[E, V] = f32(v) * dt32 * cos_t, -f32(v) * dt32 * cos_t, dt32 * sin_t
            jac[N, PSI], jac[N, DEL], jac[N, V] = -f32(v) * dt32 * sin_t, f32(v) * dt32 * sin_t, dt32 * cos_t
            noise[V, V] = self.ride_accel * self.ride_accel * dt32
        else:
            self.x[V] = f32(0.0)
            jac[V, :] = f32(0.0)
            carried = self._carried_by(motion)
            if carried is not None:
                self.x[E] = self.x[E] + f32(carried[0]) * dt32
                self.x[N] = self.x[N] + f32(carried[1]) * dt32
                noise[E, E] = noise[N, N] = self.speed_sigma * self.speed_sigma * dt32
            elif motion == Motion.STAND:
                noise[E, E] = noise[N, N] = self.stand_drift * self.stand_drift * dt32
            elif motion in (Motion.MOVE, None):
                # Without a steady GPS velocity a carried helmet, or one with no IMU, only spreads; fixes pull it.
                spread = max(self.move_speed, f32(self.last_speed))
                noise[E, E] = noise[N, N] = spread * spread * dt32
        self._propagate(jac, noise)
        if motion != Motion.RIDE:
            self.cov[V, :] = self.cov[:, V] = f32(0.0)
            self.cov[V, V] = f32(1.0)
            self.speed_known = False

    def gap(self, gap_s: float) -> None:
        """Samples were lost for gap_s: the head may have turned meanwhile."""
        if self.placed:
            # Like any turn, a hidden one belongs to the head until the offset hands it over.
            hidden = (self.gap_yaw * f32(gap_s)) ** 2
            for a, b in ((PSI, PSI), (DEL, DEL), (PSI, DEL), (DEL, PSI)):
                self.cov[a, b] = self.cov[a, b] + hidden

    def imu_lost(self) -> None:
        """The IMU stopped: the heading is unknown until a GPS course gives it again."""
        self.heading_known = False
        if self.placed:
            self.cov[PSI, :] = self.cov[:, PSI] = f32(0.0)
            self.cov[PSI, PSI] = f32(math.pi * math.pi)

    def _steady(self, fix: Fix) -> None:
        # A velocity counts once velocity_fixes fixes in a row agree on the course: a window's fake speeds wander.
        self.recent.append((fix.t_s, fix.speed_m_s, fix.course_deg))
        self.velocity = None
        if len(self.recent) < self.recent.maxlen or fix.t_s - self.recent[0][0] > self.recent.maxlen:
            return
        if any(s is None or c is None or s < self.steady_speed for _, s, c in self.recent):
            return
        last = fix.course_deg
        if max(abs((c - last + 180.0) % 360.0 - 180.0) for _, _, c in self.recent) > self.steady_deg:
            return
        course = fix.course_deg * DEG
        self.velocity = (fix.speed_m_s * math.sin(course), fix.speed_m_s * math.cos(course))
        self.velocity_age = 0.0

    def step(self, length_m: float) -> None:
        """One step of length_m before the wearer's scale, along the walking direction."""
        if not self.placed:
            return
        if not self.heading_known:
            # Without a heading a step only spreads the place.
            self.cov[E, E] = self.cov[E, E] + f32(length_m * length_m)
            self.cov[N, N] = self.cov[N, N] + f32(length_m * length_m)
            return
        theta = float(self.x[PSI] - self.x[DEL])
        sin_t, cos_t = f32(math.sin(theta)), f32(math.cos(theta))
        scale = self.x[S]
        d = scale * f32(length_m)
        self.x[E] = self.x[E] + d * sin_t
        self.x[N] = self.x[N] + d * cos_t
        jac = np.eye(STATES, dtype=f32)
        jac[E, PSI], jac[E, DEL], jac[E, S] = d * cos_t, -d * cos_t, f32(length_m) * sin_t
        jac[N, PSI], jac[N, DEL], jac[N, S] = -d * sin_t, d * sin_t, f32(length_m) * cos_t
        along = (self.step_len_sigma * d) ** 2
        across = (self.step_dir_sigma * d) ** 2
        noise = np.zeros((STATES, STATES), dtype=f32)
        noise[E, E] = along * sin_t * sin_t + across * cos_t * cos_t
        noise[N, N] = along * cos_t * cos_t + across * sin_t * sin_t
        noise[E, N] = noise[N, E] = (along - across) * sin_t * cos_t
        noise[S, S] = self.scale_rw * self.scale_rw
        self._propagate(jac, noise)
        self.x[S] = np.clip(self.x[S], self.scale_min, self.scale_max)

    def _update(
        self, obs: np.ndarray, y: np.ndarray, obs_var: np.ndarray, gate: np.float32, nis: list | None = None
    ) -> bool:
        innov = (obs @ self.cov @ obs.T + obs_var).astype(f32)
        innov_inv = np.linalg.inv(innov.astype(np.float64)).astype(f32)
        d2 = float(y @ innov_inv @ y)
        if nis is not None:
            nis.append(d2)
        if d2 > float(gate):
            return False
        gain = (self.cov @ obs.T @ innov_inv).astype(f32)
        self.x = (self.x + gain @ y).astype(f32)
        keep = (np.eye(STATES, dtype=f32) - gain @ obs).astype(f32)
        self.cov = (keep @ self.cov @ keep.T + gain @ obs_var @ gain.T).astype(f32)
        self.cov = ((self.cov + self.cov.T) * f32(0.5)).astype(f32)
        return True

    def _reinit(self, fix_t: float, east: float, north: float, sigma: np.float32) -> bool:
        self.rejected = [r for r in self.rejected if fix_t - r[0] <= self.reinit_s]
        self.rejected.append((fix_t, east, north))
        if len(self.rejected) < self.reinit_count:
            return False
        ts = np.array([r[0] for r in self.rejected])
        es = np.array([r[1] for r in self.rejected])
        ns = np.array([r[2] for r in self.rejected])
        # A straight line at a steady speed through the refused fixes: standing still is the line of speed 0.
        tm = ts - ts.mean()
        span = float(tm @ tm)
        ve = float(tm @ (es - es.mean())) / span if span > 0 else 0.0
        vn = float(tm @ (ns - ns.mean())) / span if span > 0 else 0.0
        fit_e = es.mean() + ve * tm
        fit_n = ns.mean() + vn * tm
        if float(np.max(np.hypot(es - fit_e, ns - fit_n))) > 3.0 * float(sigma):
            return False
        # The fixes agree among themselves and not with the filter: the filter is the one that is wrong.
        self.x[E] = f32(fit_e[-1]) - self.x[BE]
        self.x[N] = f32(fit_n[-1]) - self.x[BN]
        for at in (E, N):
            self.cov[at, :] = self.cov[:, at] = f32(0.0)
            self.cov[at, at] = f32(4.0) * sigma * sigma
        speed = math.hypot(ve, vn)
        if speed >= self.ride_speed:
            self.x[V] = f32(speed)
            self.x[PSI] = f32(wrap(math.atan2(ve, vn) + float(self.x[DEL])))
            self.cov[V, :] = self.cov[:, V] = f32(0.0)
            self.cov[V, V] = f32(1.0)
            self.cov[PSI, :] = self.cov[:, PSI] = f32(0.0)
            self.cov[PSI, PSI] = f32((10.0 * DEG) ** 2) + self.cov[DEL, DEL]
            self.heading_known = True
        self.rejected = []
        return True

    def fix(self, fix: Fix, motion: Motion | None, step_speed: float | None) -> bool:
        """Correct the state with one fix; false when its place was refused."""
        self._steady(fix)
        if self.rest_s >= self.settle_s and self.velocity is None and fix.speed_m_s is not None:
            # A receiver that reports a wandering speed at rest sits in multipath: its slow error is large too.
            self.fake_sq = self.fake_sq + self.nis_alpha * (f32(fix.speed_m_s) ** 2 - self.fake_sq)
        sigma = max(self.white_min, self.white * f32(fix.hdop)) * np.sqrt(self.gps_scale, dtype=f32)
        if not self.placed:
            self._start(fix, sigma)
            self.last_kept_s = fix.t_s
            self.kept += 1
            self._altitude(fix, sigma, motion, 0.0)
            return True
        self.last_hdop = f32(fix.hdop)
        self.last_speed = fix.speed_m_s or 0.0
        east, north = self.plane.to_plane(fix.lat_e7, fix.lon_e7)
        if (
            motion not in (Motion.RIDE, Motion.STILL)
            and fix.speed_m_s is not None
            and fix.speed_m_s >= self.ride_speed
            and self.last_kept_s is not None
        ):
            # A vehicle moving ahead of RIDE: the place may be as far off as the GPS speed carried it.
            reach = f32(fix.speed_m_s * max(fix.t_s - self.last_kept_s, 1.0))
            self.cov[E, E] = self.cov[E, E] + reach * reach
            self.cov[N, N] = self.cov[N, N] + reach * reach
        if math.hypot(east, north) > self.origin_m:
            self._move_origin(fix)
            east, north = 0.0, 0.0
        obs = np.zeros((2, STATES), dtype=f32)
        obs[0, E] = obs[0, BE] = obs[1, N] = obs[1, BN] = f32(1.0)
        y = np.array([east - float(self.x[E] + self.x[BE]), north - float(self.x[N] + self.x[BN])], dtype=f32)
        obs_var = np.eye(2, dtype=f32) * sigma * sigma
        nis: list[float] = []
        kept = self._update(obs, y, obs_var, self.gate2, nis)
        # The GPS's own noise is not known in advance: a sky and a window differ tenfold, so the innovations size it.
        if nis:
            self.nis = self.nis + self.nis_alpha * (f32(min(nis[0], 50.0)) - self.nis)
            self.gps_scale = f32(
                min(
                    max(float(self.gps_scale * self.nis / f32(2.0)), float(self.nis_scale_min)),
                    float(self.nis_scale_max),
                )
            )
        fake = math.sqrt(float(self.fake_sq)) / float(self.fake_speed)
        self.slow_scale = f32(min(max(float(self.gps_scale), fake), float(self.nis_scale_max)))
        if kept:
            self.rejected = []
        else:
            kept = self._reinit(fix.t_s, east, north, sigma)
        if kept:
            self.kept += 1
            self.last_kept_s = fix.t_s
        else:
            self.refused += 1
        self._course(fix, motion)
        self._speed(fix, motion, step_speed)
        self._altitude(fix, sigma, motion, 0.0)
        return kept

    def _course(self, fix: Fix, motion: Motion) -> None:
        moving = motion in (Motion.WALK, Motion.RUN, Motion.RIDE)
        if fix.course_deg is None or fix.speed_m_s is None or fix.speed_m_s < self.course_min or not moving:
            return
        sigma = min(max(float(self.speed_sigma) / fix.speed_m_s, self.course_sigma_min), self.course_sigma_max)
        course = wrap(fix.course_deg * DEG)
        if not self.heading_known:
            self.x[PSI] = f32(wrap(course + float(self.x[DEL])))
            self.cov[PSI, :] = self.cov[:, PSI] = f32(0.0)
            self.cov[PSI, PSI] = f32(sigma * sigma) + self.cov[DEL, DEL]
            self.cov[PSI, DEL] = self.cov[DEL, PSI] = self.cov[DEL, DEL]
            self.heading_known = True
            return
        obs = np.zeros((1, STATES), dtype=f32)
        obs[0, PSI], obs[0, DEL] = f32(1.0), f32(-1.0)
        y = np.array([wrap(course - float(self.x[PSI] - self.x[DEL]))], dtype=f32)
        self._update(obs, y, np.array([[sigma * sigma]], dtype=f32), self.gate1)
        self.x[PSI] = f32(wrap(float(self.x[PSI])))

    def _speed(self, fix: Fix, motion: Motion, step_speed: float | None) -> None:
        if fix.speed_m_s is None:
            return
        obs = np.zeros((1, STATES), dtype=f32)
        obs_var = np.array([[self.speed_sigma * self.speed_sigma]], dtype=f32)
        if motion == Motion.RIDE:
            if not self.speed_known:
                # A ride starts from the receiver's speed, never from 0 through the gate.
                self.x[V] = f32(fix.speed_m_s)
                self.cov[V, :] = self.cov[:, V] = f32(0.0)
                self.cov[V, V] = obs_var[0, 0]
                self.speed_known = True
                return
            obs[0, V] = f32(1.0)
            y = np.array([fix.speed_m_s - float(self.x[V])], dtype=f32)
        elif motion in (Motion.WALK, Motion.RUN) and step_speed and fix.speed_m_s >= self.course_min:
            # The steps' own speed, scale times length times cadence, against the receiver's Doppler speed.
            obs[0, S] = f32(step_speed)
            y = np.array([fix.speed_m_s - float(self.x[S]) * step_speed], dtype=f32)
        else:
            return
        self._update(obs, y, obs_var, self.gate1)
        self.x[S] = np.clip(self.x[S], self.scale_min, self.scale_max)

    def _altitude(self, fix: Fix, sigma: np.float32, motion: Motion, dt: float) -> None:
        if fix.alt_m is None:
            return
        noise = self.alt_factor * sigma
        if self.alt_var < 0:
            self.alt, self.alt_var = f32(fix.alt_m), noise * noise
            return
        gain = self.alt_var / (self.alt_var + noise * noise)
        innovation = f32(fix.alt_m) - self.alt
        if innovation * innovation > self.gate1 * (self.alt_var + noise * noise):
            return
        self.alt = self.alt + gain * innovation
        self.alt_var = (f32(1.0) - gain) * self.alt_var

    def climb(self, dt: float, motion: Motion | None) -> None:
        """The altitude's spread grows with time as the wearer may climb."""
        if self.alt_var < 0:
            return
        rate = {
            Motion.STILL: 0.0,
            Motion.STAND: 0.02,
            Motion.WALK: 0.3,
            Motion.RUN: 0.5,
            Motion.RIDE: 1.0,
            Motion.MOVE: 0.5,
            None: 1.0,
        }[motion]
        self.alt_var = self.alt_var + f32(rate * rate * dt)

    def _move_origin(self, fix: Fix) -> None:
        lat, lon = self.plane.to_degrees(float(self.x[E]), float(self.x[N]))
        self.plane = Plane(fix.lat_e7, fix.lon_e7)
        east, north = self.plane.to_plane(lat, lon)
        self.x[E], self.x[N] = f32(east), f32(north)

    def accuracy_m(self) -> float:
        """Radius holding 68 % of the place's spread: its ellipse's larger axis over the GPS's slow-error floor."""
        a, b, c = float(self.cov[E, E]), float(self.cov[N, N]), float(self.cov[E, N])
        largest = 0.5 * (a + b) + math.sqrt(max(0.25 * (a - b) ** 2 + c * c, 0.0))
        floor = float(self.accuracy_floor * self.last_hdop) ** 2 * float(self.slow_scale)
        return float(R68) * math.sqrt(max(largest, 0.0) + floor)

    def degrees(self) -> tuple[int, int]:
        return self.plane.to_degrees(float(self.x[E]), float(self.x[N]))
