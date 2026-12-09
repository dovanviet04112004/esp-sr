"""Labelled positioning scenes (KEHOACH 3.20): a helmet's MPU-6500 at 100 Hz and a GPS at 1 Hz along a known route, one
scene per case §3.20 lists, so dsp.nav.chain can be scored against the truth. The chip's errors are board C's own
(measurements/board_c.md §4.33): a gyro bias of a few deg/s, 0.045 deg/s of noise, 1.1 mg of accelerometer noise.
Run: python -m srpipe.scenes.walk [names…] scores every scene, or the named ones, and prints one line each.
"""

from __future__ import annotations

import argparse
import math
from dataclasses import dataclass, field

import numpy as np

from srpipe.dsp.nav import NavConfig
from srpipe.dsp.nav.fuse import Fix, Plane
from srpipe.dsp.nav.steps import Motion

RATE_HZ = 100
DT = 1.0 / RATE_HZ
G = 9.80665
ACCEL_LSB_PER_G = 4096.0
GYRO_LSB_PER_DPS = 32.8
COUNTS_MAX = 32767
ORIGIN = (209737557, 1058419810)  # one place on the map, so scenes repeat
DEG = math.pi / 180.0


@dataclass(frozen=True)
class Segment:
    """One stretch of a scene."""

    kind: str  # still, stand, walk, run, stairs, ride, carry
    seconds: float
    speed: float = 0.0  # m/s along the ground
    turn_deg: float = 0.0  # body turn at the start, done over turn_s
    look: bool = False  # the head looks around while walking
    nod: bool = False  # nods and talks while standing
    capture: bool = False  # a photo at the segment's middle
    gps: str = "sky"  # sky, window, urban, none
    vibration_g: float = 0.0  # a vehicle's shaking, RMS


@dataclass(frozen=True)
class Scene:
    name: str
    segments: tuple[Segment, ...]
    seed: int = 1
    gyro_bias_dps: tuple[float, float, float] = (2.8, 3.2, -0.8)
    mount_pitch_deg: float = 10.0


@dataclass
class Rendered:
    """The scene's sensor streams and its truth."""

    t: np.ndarray
    accel: np.ndarray  # counts, n x 3
    gyro: np.ndarray  # counts, n x 3
    east: np.ndarray  # truth, m
    north: np.ndarray
    motion: np.ndarray  # truth Motion per sample
    azimuth_deg: np.ndarray  # the camera's heading, truth
    fixes: list[Fix]
    captures: list[float]
    steps: int
    walked_m: np.ndarray  # distance along the route, m
    gps_off: np.ndarray  # truth: no fix at this sample's second
    plane: Plane = field(repr=False, default=None)


def _rot(axis: str, angle: np.ndarray) -> np.ndarray:
    c, s = np.cos(angle), np.sin(angle)
    one, zero = np.ones_like(angle), np.zeros_like(angle)
    if axis == "x":
        rows = [[one, zero, zero], [zero, c, -s], [zero, s, c]]
    elif axis == "y":
        rows = [[c, zero, s], [zero, one, zero], [-s, zero, c]]
    else:
        rows = [[c, -s, zero], [s, c, zero], [zero, zero, one]]
    return np.moveaxis(np.array(rows), (0, 1), (-2, -1))


GAIT = {"walk": (0.9, 0.7, 0.025), "run": (1.4, 0.4, 0.06), "stairs": (1.6, 0.0, 0.03)}  # cadence = a + b v, bob m
MOTION_OF = {
    "still": Motion.STILL,
    "stand": Motion.STAND,
    "walk": Motion.WALK,
    "run": Motion.RUN,
    "stairs": Motion.WALK,
    "ride": Motion.RIDE,
    "carry": Motion.MOVE,
}
# Per profile: white and slow error (m), slow error's tau (s), HDOP, jump chance and size (m), fake still speed (m/s).
GPS = {
    "sky": (0.8, 1.5, 60.0, 1.1, 0.0, 0.0, 0.05),
    "window": (2.5, 8.0, 300.0, 1.8, 0.01, 30.0, 0.8),
    "urban": (2.0, 5.0, 30.0, 1.6, 0.03, 40.0, 0.3),
}


def render(scene: Scene) -> Rendered:
    """The streams the board would hear along the scene, and the truth they come from."""
    rng = np.random.default_rng(scene.seed)
    n_per = [round(s.seconds * RATE_HZ) for s in scene.segments]
    n = sum(n_per)
    t = np.arange(n) * DT
    speed = np.zeros(n)
    heading = np.zeros(n)  # the body's, clockwise from north, rad
    cadence = np.zeros(n)
    bob = np.zeros(n)
    climb = np.zeros(n)
    motion = np.zeros(n, dtype=np.int64)
    look = np.zeros(n)
    nod = np.zeros(n)
    vibration = np.zeros(n)
    gps_kind = []
    captures = []
    at, body = 0, 0.0
    for seg, count in zip(scene.segments, n_per, strict=True):
        part = slice(at, at + count)
        local = np.arange(count) * DT
        turn_s = 1.0 if seg.kind in ("walk", "run", "stairs", "carry") else 4.0
        ramp = np.clip(local / turn_s, 0.0, 1.0)
        heading[part] = body + seg.turn_deg * DEG * (3 * ramp**2 - 2 * ramp**3)
        body += seg.turn_deg * DEG
        if seg.kind in GAIT:
            a, b, height = GAIT[seg.kind]
            speed[part] = seg.speed * np.clip(local / 0.8, 0.0, 1.0)
            cadence[part] = a + b * seg.speed
            bob[part] = height
            climb[part] = 0.17 * cadence[part] if seg.kind == "stairs" else 0.0
        elif seg.kind == "ride":
            edge = np.minimum(local, seg.seconds - local)
            speed[part] = seg.speed * np.clip(edge / 5.0, 0.0, 1.0)
            vibration[part] = seg.vibration_g
        elif seg.kind == "carry":
            speed[part] = seg.speed
            cadence[part] = 1.8
        motion[part] = MOTION_OF[seg.kind]
        if seg.look:
            for start in np.arange(3.0, seg.seconds - 4.0, rng.uniform(5.0, 8.0)):
                side = rng.choice([-1.0, 1.0]) * rng.uniform(30.0, 70.0) * DEG
                hold = rng.uniform(1.0, 2.5)
                rise = np.clip((local - start) / 0.4, 0.0, 1.0) - np.clip((local - start - 0.4 - hold) / 0.4, 0.0, 1.0)
                look[part] += side * (3 * rise**2 - 2 * rise**3)
        if seg.kind == "stand":
            # A standing head is never a table: slow sway of a few degrees.
            look[part] += 3.0 * DEG * np.sin(0.37 * local + rng.uniform(0, 6)) + 2.0 * DEG * np.sin(1.1 * local)
            nod[part] += 1.5 * DEG * np.sin(0.83 * local + rng.uniform(0, 6))
        if seg.nod:
            phase = 2 * math.pi * 1.5 * local
            nod[part] = np.where((local % 6.0) < 2.0, 12.0 * DEG * np.sin(phase), 0.0) + 2.0 * DEG * np.sin(0.3 * local)
            look[part] += 8.0 * DEG * np.sin(0.21 * local) + 5.0 * DEG * np.sin(0.47 * local + 1.0)
        if seg.capture:
            captures.append(float(t[at + count // 2]))
        gps_kind += [seg.gps] * count
        at += count
    # The body's route on the ground, then the head on top of it.
    east = np.cumsum(speed * np.sin(heading)) * DT
    north = np.cumsum(speed * np.cos(heading)) * DT
    walked = np.cumsum(speed) * DT
    phase = np.cumsum(cadence) * DT
    up = 1.65 + np.cumsum(climb) * DT + bob * np.cos(2 * math.pi * phase)
    surge = 0.4 * bob * np.cos(2 * math.pi * phase + math.pi / 2)
    sway = 0.6 * bob * np.cos(math.pi * phase)
    carry = motion == Motion.MOVE
    head_yaw = heading + look + np.where(carry, 25.0 * DEG * np.sin(2 * math.pi * 0.9 * t), 0.0)
    pitch = (
        nod
        + 1.5 * DEG * np.sin(2 * math.pi * phase)
        + np.where(carry, 35.0 * DEG * np.sin(2 * math.pi * 0.9 * t + 0.5), 0.0)
    )
    roll = 1.0 * DEG * np.sin(math.pi * phase) + np.where(carry, 20.0 * DEG * np.sin(2 * math.pi * 0.7 * t), 0.0)
    pos = np.stack(
        [
            east + surge * np.sin(heading) + sway * np.cos(heading),
            north + surge * np.cos(heading) - sway * np.sin(heading),
            up,
        ],
        axis=1,
    )
    accel_world = np.gradient(np.gradient(pos, DT, axis=0), DT, axis=0)
    accel_world[:, 2] += G
    # Head axes forward, left, up in East-North-Up; yaw clockwise from north, pitch up positive, roll about forward.
    forward = np.stack([np.sin(head_yaw) * np.cos(pitch), np.cos(head_yaw) * np.cos(pitch), np.sin(pitch)], axis=1)
    level_left = np.stack([-np.cos(head_yaw), np.sin(head_yaw), np.zeros(n)], axis=1)
    level_up = np.cross(forward, level_left)
    left = level_left * np.cos(roll)[:, None] + level_up * np.sin(roll)[:, None]
    head_up = level_up * np.cos(roll)[:, None] - level_left * np.sin(roll)[:, None]
    world_from_head = np.stack([forward, left, head_up], axis=2)
    # Board C on the helmet: X right, Y down, Z the camera looking forward, tilted up by the mount.
    head_from_board = np.array([[0.0, 0.0, 1.0], [-1.0, 0.0, 0.0], [0.0, -1.0, 0.0]])
    mount = _rot("x", np.array(-scene.mount_pitch_deg * DEG))
    world_from_board = world_from_head @ head_from_board @ mount
    board_from_world = np.transpose(world_from_board, (0, 2, 1))
    force = np.einsum("nij,nj->ni", board_from_world, accel_world) / G
    force += vibration[:, None] * rng.standard_normal((n, 3))
    force += rng.normal(0.0, 0.0011, (n, 3))
    # Rotation rate in the board's axes from one attitude to the next.
    delta = np.einsum("nij,njk->nik", board_from_world[:-1], world_from_board[1:])
    rate = np.stack(
        [delta[:, 2, 1] - delta[:, 1, 2], delta[:, 0, 2] - delta[:, 2, 0], delta[:, 1, 0] - delta[:, 0, 1]], axis=1
    )
    rate = np.vstack([rate, rate[-1:]]) / (2.0 * DT) / DEG
    rate += np.array(scene.gyro_bias_dps) + rng.normal(0.0, 0.045, (n, 3))
    accel_counts = np.clip(np.round(force * ACCEL_LSB_PER_G), -COUNTS_MAX, COUNTS_MAX).astype(np.int16)
    gyro_counts = np.clip(np.round(rate * GYRO_LSB_PER_DPS), -COUNTS_MAX, COUNTS_MAX).astype(np.int16)
    camera_world = np.einsum("nij,j->ni", world_from_board, np.array([0.0, 0.0, 1.0]))
    azimuth = np.degrees(np.arctan2(camera_world[:, 0], camera_world[:, 1])) % 360.0
    plane = Plane(*ORIGIN)
    fixes, gps_off = _gps(rng, t, pos, speed, heading, motion, gps_kind, plane)
    return Rendered(
        t=t,
        accel=accel_counts,
        gyro=gyro_counts,
        east=pos[:, 0],
        north=pos[:, 1],
        motion=motion,
        azimuth_deg=azimuth,
        fixes=fixes,
        captures=captures,
        steps=round(float(np.sum(cadence * (bob > 0)) * DT)),
        walked_m=walked,
        gps_off=gps_off,
        plane=plane,
    )


def _gps(rng, t, pos, speed, heading, motion, kinds, plane) -> tuple[list[Fix], np.ndarray]:
    fixes = []
    off = np.zeros(len(t), dtype=bool)
    slow = np.zeros(2)
    for second in range(1, int(t[-1])):
        i = second * RATE_HZ
        kind = kinds[i]
        if kind == "none":
            off[i : i + RATE_HZ] = True
            continue
        white, slow_sigma, tau, hdop, jump_chance, jump_m, fake = GPS[kind]
        a = math.exp(-1.0 / tau)
        slow = a * slow + slow_sigma * math.sqrt(1 - a * a) * rng.standard_normal(2)
        error = slow + white * rng.standard_normal(2)
        if rng.random() < jump_chance:
            error += jump_m * rng.uniform(0.5, 1.0) * rng.standard_normal(2)
        east, north = pos[i, 0] + error[0], pos[i, 1] + error[1]
        lat, lon = plane.to_degrees(east, north)
        true_v = np.array([speed[i] * math.sin(heading[i]), speed[i] * math.cos(heading[i])])
        noisy_v = true_v + rng.normal(0.0, 0.1 if speed[i] > 0 else fake, 2)
        reported = float(np.hypot(*noisy_v))
        course = float(np.degrees(np.arctan2(noisy_v[0], noisy_v[1])) % 360.0)
        fixes.append(
            Fix(
                t_s=float(t[i]),
                lat_e7=lat,
                lon_e7=lon,
                hdop=hdop + 0.1 * rng.random(),
                satellites=9,
                speed_m_s=reported,
                course_deg=course,
                alt_m=5.0 + float(pos[i, 2]) + rng.normal(0.0, 3.0),
            )
        )
    return fixes, off


def _sky(seconds, **kw) -> Segment:
    return Segment(seconds=seconds, **kw)


SCENES: tuple[Scene, ...] = (
    Scene("table_window", (Segment("still", 1200, gps="window"),), seed=11),
    Scene("table_sky", (Segment("still", 600),), seed=12),
    Scene("stand_talk", (Segment("still", 20), Segment("stand", 600, nod=True, gps="window")), seed=13),
    Scene(
        "square_stops",
        (
            Segment("still", 20),
            Segment("walk", 40, 1.3),
            Segment("stand", 20, capture=True),
            Segment("walk", 40, 1.3, turn_deg=90),
            Segment("stand", 20, capture=True),
            Segment("walk", 40, 1.3, turn_deg=90),
            Segment("stand", 20, capture=True),
            Segment("walk", 40, 1.3, turn_deg=90),
            Segment("stand", 20, capture=True),
        ),
        seed=14,
    ),
    Scene(
        "walk_look",
        (Segment("still", 20), Segment("walk", 200, 1.3, look=True), Segment("stand", 20, capture=True)),
        seed=15,
    ),
    Scene(
        "short_hops",
        tuple(
            [Segment("still", 20)]
            + [
                s
                for k in range(8)
                for s in (Segment("walk", 15, 1.2, turn_deg=(-1) ** k * 30), Segment("stand", 15, capture=True))
            ]
        ),
        seed=16,
    ),
    Scene(
        "paces",
        (
            Segment("still", 20),
            Segment("walk", 60, 0.6),
            Segment("walk", 60, 1.3),
            Segment("walk", 60, 1.8),
            Segment("run", 60, 3.2),
            Segment("stand", 20, capture=True),
        ),
        seed=17,
    ),
    Scene(
        "stairs",
        (
            Segment("still", 20),
            Segment("stairs", 40, 0.4),
            Segment("walk", 30, 1.2),
            Segment("stand", 15, capture=True),
        ),
        seed=18,
    ),
    Scene(
        "outages",
        (
            Segment("still", 20),
            Segment("walk", 60, 1.3),
            Segment("walk", 30, 1.3, gps="none"),
            Segment("walk", 60, 1.3, gps="urban"),
            Segment("walk", 120, 1.3, turn_deg=60, gps="none"),
            Segment("walk", 60, 1.3),
            Segment("stand", 20, capture=True),
        ),
        seed=19,
    ),
    Scene(
        "motorbike",
        (
            Segment("still", 20),
            Segment("walk", 15, 1.2),
            Segment("stand", 10),
            Segment("ride", 120, 10.0, vibration_g=0.12),
            Segment("ride", 30, 0.0, vibration_g=0.08),
            Segment("ride", 90, 10.0, turn_deg=90, vibration_g=0.12),
            Segment("ride", 20, 10.0, gps="none", vibration_g=0.12),
            Segment("ride", 60, 10.0, vibration_g=0.12),
            Segment("stand", 20, capture=True),
        ),
        seed=20,
    ),
    Scene(
        "car",
        (Segment("still", 20), Segment("ride", 300, 12.0, vibration_g=0.03), Segment("still", 20, capture=True)),
        seed=21,
    ),
    Scene("carry", (Segment("still", 20), Segment("carry", 90, 1.2), Segment("still", 20, capture=True)), seed=22),
    Scene(
        "boot_walking",
        (Segment("walk", 120, 1.3), Segment("walk", 60, 1.3, turn_deg=90), Segment("stand", 20, capture=True)),
        seed=23,
        gyro_bias_dps=(-2.0, 3.5, 1.5),
    ),
    Scene(
        "indoor_start",
        (
            Segment("still", 20, gps="none"),
            Segment("walk", 60, 1.2, gps="none"),
            Segment("walk", 90, 1.3),
            Segment("stand", 20, capture=True),
        ),
        seed=24,
    ),
)


def main() -> None:
    from srpipe.metrics.nav import score

    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("names", nargs="*")
    names = set(parser.parse_args().names)
    cfg = NavConfig.load()
    for scene in SCENES:
        if not names or scene.name in names:
            print(score(scene, render(scene), cfg).line())


if __name__ == "__main__":
    main()
