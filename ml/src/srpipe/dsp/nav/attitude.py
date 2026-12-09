"""Attitude of dsp_nav (KEHOACH 3.20): a Mahony filter levels the board from its gyro and gravity, and learns the gyro
bias while the board is still. float32 throughout, operation for operation as dsp_nav/src/attitude.c.

The quaternion turns the board's axes into the world's East, North, Up. Heading changes are clockwise seen from above,
as a compass reads them.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np

from srpipe.dsp.nav import NavConfig

f32 = np.float32
ONE = f32(1.0)
HALF = f32(0.5)
TWO = f32(2.0)
DEG = f32(np.pi / 180.0)
G_PER_MG = f32(0.001)
SATURATED_COUNTS = 32700  # a sample this close to full scale has clipped


def _dot(a: np.ndarray, b: np.ndarray) -> np.float32:
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def _cross(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    return np.array(
        [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
        dtype=f32,
    )


def _norm(a: np.ndarray) -> np.float32:
    return np.sqrt(_dot(a, a), dtype=f32)


@dataclass(frozen=True)
class AttitudeOut:
    """One sample's results."""

    up: np.ndarray  # the world's up in the board's axes, unit
    vertical_g: np.float32  # acceleration along up with gravity taken out, g
    yaw_rad: np.float32  # heading change over the sample, clockwise seen from above
    swing_dps: np.float32  # rotation rate about horizontal axes: nods and tilts, deg/s
    still: bool
    saturated: bool  # a sensor clipped: no correction, no step
    gyro_clipped: bool  # the gyro clipped: part of this sample's turn is lost


class Attitude:
    """The board's attitude and gyro bias, one MPU-6500 sample at a time."""

    def __init__(self, cfg: NavConfig, accel_lsb_per_g: float, gyro_lsb_per_dps: float) -> None:
        att = cfg.att
        self.dt = f32(1.0 / cfg.rate_hz)
        self.accel_scale = f32(1.0 / accel_lsb_per_g)
        self.gyro_scale = f32(np.pi / 180.0 / gyro_lsb_per_dps)
        self.trust_g = f32(att["accel_trust_mg"]) * G_PER_MG
        self.kp_still = f32(att["kp_still"])
        self.kp_move = f32(att["kp_move"])
        self.ki = f32(att["ki"])
        self.still_rate_sd = f32(att["still_gyro_sd_dps"]) * DEG
        self.still_sd_g = f32(att["still_mg"]) * G_PER_MG
        self.window_alpha = self.dt / f32(att["still_window_ms"] / 1000.0)
        self.still_samples = round(att["still_s"] * cfg.rate_hz)
        self.bias_alpha = self.dt / f32(att["bias_tau_s"])
        self.bias_max = f32(att["bias_max_dps"]) * DEG
        self.q = np.array([1.0, 0.0, 0.0, 0.0], dtype=f32)
        self.bias = np.zeros(3, dtype=f32)
        self.mag_mean = ONE
        self.mag_var = f32(0.0)
        self.rate_mean = np.zeros(3, dtype=f32)
        self.rate_var = f32(0.0)
        self.still_count = 0
        self.started = False

    def gap(self) -> None:
        """Samples were lost before the next one: stillness has to be seen again."""
        self.still_count = 0

    def restart(self) -> None:
        """The IMU is back after being lost: level again from gravity, keep the learnt bias."""
        self.started = False
        self.still_count = 0

    def up(self) -> np.ndarray:
        """The world's up in the board's axes from the quaternion."""
        w, x, y, z = self.q
        return np.array([TWO * (x * z - w * y), TWO * (y * z + w * x), w * w - x * x - y * y + z * z], dtype=f32)

    def _level(self, measured_up: np.ndarray) -> None:
        # The rotation taking the measured up onto the world's: yaw is free, so heading starts at 0.
        axis = _cross(measured_up, np.array([0.0, 0.0, 1.0], dtype=f32))
        sin_angle = _norm(axis)
        cos_angle = measured_up[2]
        if sin_angle < f32(1e-6):
            self.q = np.array([1.0, 0.0, 0.0, 0.0] if cos_angle > 0 else [0.0, 1.0, 0.0, 0.0], dtype=f32)
            return
        # Transcendentals run in double and round once, as attitude.c calls atan2, sin and cos.
        angle = f32(math.atan2(float(sin_angle), float(cos_angle)))
        half_sin = f32(math.sin(float(angle * HALF))) / sin_angle
        self.q = np.array(
            [f32(math.cos(float(angle * HALF))), axis[0] * half_sin, axis[1] * half_sin, axis[2] * half_sin], dtype=f32
        )

    def _turn(self, rate: np.ndarray) -> None:
        w, x, y, z = self.q
        h = HALF * self.dt
        q = np.array(
            [
                w - h * (x * rate[0] + y * rate[1] + z * rate[2]),
                x + h * (w * rate[0] + y * rate[2] - z * rate[1]),
                y + h * (w * rate[1] - x * rate[2] + z * rate[0]),
                z + h * (w * rate[2] + x * rate[1] - y * rate[0]),
            ],
            dtype=f32,
        )
        self.q = q / np.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3], dtype=f32)

    def step(self, accel_counts: np.ndarray, gyro_counts: np.ndarray) -> AttitudeOut:
        """Take one sample of the chip's counts."""
        gyro_clipped = bool(np.max(np.abs(gyro_counts)) >= SATURATED_COUNTS)
        saturated = gyro_clipped or bool(np.max(np.abs(accel_counts)) >= SATURATED_COUNTS)
        accel = np.asarray(accel_counts, dtype=f32) * self.accel_scale
        rate_raw = np.asarray(gyro_counts, dtype=f32) * self.gyro_scale
        magnitude = _norm(accel)
        if not self.started:
            if magnitude > f32(0.0):
                self._level(accel / magnitude)
            self.mag_mean = magnitude
            self.rate_mean = rate_raw.copy()
            self.started = True
        offset = magnitude - self.mag_mean
        self.mag_mean = self.mag_mean + self.window_alpha * offset
        self.mag_var = self.mag_var + self.window_alpha * (offset * offset - self.mag_var)
        drift = rate_raw - self.rate_mean
        self.rate_mean = self.rate_mean + self.window_alpha * drift
        self.rate_var = self.rate_var + self.window_alpha * (_dot(drift, drift) - self.rate_var)
        # The spread, not the size: the chip's own bias is a steady part of every reading (KEHOACH 3.20).
        quiet = (
            not saturated
            and np.sqrt(self.rate_var, dtype=f32) < self.still_rate_sd
            and np.sqrt(self.mag_var, dtype=f32) < self.still_sd_g
            and _norm(rate_raw) < self.bias_max
        )
        self.still_count = self.still_count + 1 if quiet else 0
        still = self.still_count >= self.still_samples
        error = np.zeros(3, dtype=f32)
        if not saturated and magnitude > f32(0.0) and abs(magnitude - ONE) < self.trust_g:
            error = _cross(accel / magnitude, self.up())
        if still and self.still_count == self.still_samples:
            # Stillness just began: the window's mean is already the bias to a few thousandths of a deg/s.
            self.bias = self.rate_mean.copy()
        elif still:
            self.bias = self.bias + self.bias_alpha * (rate_raw - self.bias)
        else:
            self.bias = self.bias - self.ki * self.dt * error
        self.bias = np.clip(self.bias, -self.bias_max, self.bias_max).astype(f32)
        gain = self.kp_still if still else self.kp_move
        self._turn(rate_raw - self.bias + gain * error)
        up = self.up()
        true_rate = rate_raw - self.bias
        about_up = _dot(true_rate, up)
        swing = _norm(true_rate - about_up * up) / DEG
        vertical = _dot(accel, up) - ONE if not saturated else f32(0.0)
        return AttitudeOut(up, vertical, -about_up * self.dt, swing, still, saturated, gyro_clipped)


def camera_angles(up: np.ndarray, axis: np.ndarray, image_up: np.ndarray) -> tuple[np.float32, np.float32]:
    """Pitch of the optical axis above the horizon and roll of the picture about it, both in degrees (KEHOACH 3.20)."""
    pitch = f32(math.asin(float(np.clip(_dot(axis, up), -ONE, ONE)))) / DEG
    level = up - _dot(up, axis) * axis
    roll = f32(math.atan2(float(_dot(_cross(image_up, level), axis)), float(_dot(image_up, level)))) / DEG
    return f32(pitch), f32(roll)
