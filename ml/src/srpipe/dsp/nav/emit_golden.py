"""Write contracts/golden/nav (KEHOACH 3.20): short scenes of srpipe.scenes.walk replayed through dsp.nav.chain the way
do_task feeds dsp_nav, with times in whole milliseconds and fixes in the integer units drv_gps gives, so the C reads the
very inputs the reference read. Each case keeps every op in heard order, every place asked for and every closed stop.
case_neg_000 holds what a step one centimetre longer gives: the C must miss it.

Run from ml/: uv run python -m srpipe.dsp.nav.emit_golden [--out contracts/golden].
"""

from __future__ import annotations

import argparse
import dataclasses
import math
from pathlib import Path

import numpy as np

from srpipe.dsp.nav import NavConfig
from srpipe.dsp.nav.chain import Chain, Place
from srpipe.dsp.nav.fuse import Fix
from srpipe.golden.gold import write_gold
from srpipe.scenes.walk import RATE_HZ, Scene, Segment, render

BLOCK = "nav"
REPO_ROOT = Path(__file__).resolve().parents[5]
ACCEL_LSB_PER_G = 4096
GYRO_LSB_PER_DPS_E1 = 328
RECORD_DELAY_MS = 2000
GET_EVERY_MS = 1000
MS_PER_S = 1000
OP_IMU, OP_LOST, OP_FIX, OP_GET, OP_AT = range(5)
LOST_CODE = 255
TOLERANCE = """# C dsp_nav against srpipe.dsp.nav (KEHOACH 3.20, E15-T51). The mirror's EKF sums in index order and
# takes its transcendentals in double, as fuse.c does, so on the host every figure matches bit for bit; the board's
# libm may move a double sin or exp by one unit in its last place. Decisions match exactly; case_neg_* steps 1 cm
# longer.
tensors:
  decide:
    max_abs: 0.0
    min_snr_db: 0.0
  place:
    max_abs: 1.0
    min_snr_db: 60.0
  figures:
    max_abs: 1.0e-3
    min_snr_db: 80.0
  stop_count:
    max_abs: 0.0
    min_snr_db: 0.0
  stops:
    max_abs: 2.0
    min_snr_db: 60.0
"""

CASES: tuple[Scene, ...] = (
    Scene(
        "walk_stops",
        (
            Segment("still", 10),
            Segment("walk", 30, 1.3, look=True),
            Segment("stand", 10, capture=True),
            Segment("walk", 20, 1.3, turn_deg=90),
            Segment("stand", 10, capture=True),
        ),
        seed=101,
    ),
    Scene(
        "ride",
        (
            Segment("still", 10),
            Segment("walk", 8, 1.2),
            Segment("stand", 5),
            Segment("ride", 30, 10.0, vibration_g=0.12),
            Segment("ride", 10, 10.0, gps="none", vibration_g=0.12),
            Segment("stand", 10, capture=True),
        ),
        seed=102,
    ),
    Scene(
        "imu_faults",
        (
            Segment("still", 10),
            Segment("walk", 20, 1.3, imu="gaps"),
            Segment("walk", 12, 1.3, imu="none"),
            Segment("walk", 15, 1.3, knock=True),
            Segment("stand", 10, capture=True),
        ),
        seed=103,
    ),
    Scene(
        "window_carry",
        (
            Segment("still", 10, gps="window"),
            Segment("stand", 25, gps="window"),
            Segment("carry", 25, 1.2),
            Segment("still", 10, capture=True),
        ),
        seed=104,
    ),
    Scene(
        "no_imu",
        (Segment("still", 10, imu="none"), Segment("walk", 25, 1.3, imu="none"), Segment("stand", 5, imu="none")),
        seed=105,
    ),
)


def _fix_row(fix: Fix) -> tuple[int, list[int]]:
    """A scene's fix in drv_gps's units: its epoch in ms and the ten columns of the fix tensor."""
    speed = fix.speed_m_s is not None
    course = fix.course_deg is not None
    alt = fix.alt_m is not None
    return round(fix.t_s * MS_PER_S), [
        fix.lat_e7,
        fix.lon_e7,
        round(fix.hdop * 10),
        fix.satellites,
        int(speed),
        min(round(fix.speed_m_s * 100), 65535) if speed else 0,
        int(course),
        round(fix.course_deg * 10) % 3600 if course else 0,
        int(alt),
        round(fix.alt_m * 10) if alt else 0,
    ]


def _as_heard(t_ms: int, row: list[int]) -> Fix:
    """The Fix dsp_nav builds from those integers: the same divisions the C makes."""
    return Fix(
        t_s=t_ms / MS_PER_S,
        lat_e7=row[0],
        lon_e7=row[1],
        hdop=row[2] / 10.0,
        satellites=row[3],
        speed_m_s=row[5] / 100.0 if row[4] else None,
        course_deg=row[7] / 10.0 if row[6] else None,
        alt_m=row[9] / 10.0 if row[8] else None,
    )


def _figures(place: Place) -> list[float]:
    def known(value: float | None, unknown: float) -> float:
        return unknown if value is None else value

    return [
        -1.0 if math.isinf(place.accuracy_m) else place.accuracy_m,
        known(place.still_s, -1.0),
        known(place.course_deg, 0.0),
        known(place.course_acc_deg, -1.0),
        place.pitch_deg,
        place.roll_deg,
        known(place.azimuth_deg, 0.0),
        known(place.azimuth_acc_deg, -1.0),
        known(place.alt_m, 0.0),
        known(place.alt_acc_m, -1.0),
    ]


def case(scene: Scene, cfg: NavConfig) -> dict[str, np.ndarray]:
    """One scene as do_task would feed it, with every place the reference reports."""
    rendered = render(scene)
    latency_ms = cfg.fuse["fix_latency_ms"]
    fail_ms = round(cfg.imu["fail_s"] * MS_PER_S)
    tick_ms = cfg.tick_ms
    rows = [_fix_row(f) for f in sorted(rendered.fixes, key=lambda f: f.t_s)]
    origin = (rows[0][1][0], rows[0][1][1])
    chain = Chain(cfg, float(ACCEL_LSB_PER_G), GYRO_LSB_PER_DPS_E1 / 10.0)
    ops: list[int] = []
    imu_t, imu, gap, lost_t, get_t = [], [], [], [], []
    decide, place, figures = [], [], []
    pending = sorted(round(shot * MS_PER_S) for shot in rendered.captures)
    at, next_get_ms, heard_ms, lost_tick_ms = 0, 0, None, None

    def asked(t_ms: int, got: Place | None, op: int) -> None:
        if got is None:
            return
        ops.append(op)
        get_t.append(t_ms)
        motion = LOST_CODE if got.motion is None else int(got.motion)
        decide.append([int(got.has_fix), motion, got.steps, int(got.source == "FUSED")])
        place.append([got.lat_e7 - origin[0], got.lon_e7 - origin[1]])
        figures.append(_figures(got))

    for i in range(len(rendered.t)):
        t_ms = i * MS_PER_S // RATE_HZ
        t_s = t_ms / MS_PER_S
        while at < len(rows) and rows[at][0] + latency_ms <= t_ms:
            ops.append(OP_FIX)
            chain.fix(_as_heard(*rows[at]))
            at += 1
        if rendered.imu_ok[i]:
            ops.append(OP_IMU)
            imu_t.append(t_ms)
            imu.append([*rendered.accel[i], *rendered.gyro[i]])
            gap.append(int(rendered.gap_before[i]))
            chain.imu(t_s, rendered.accel[i], rendered.gyro[i], bool(rendered.gap_before[i]))
            heard_ms = t_ms
        elif (heard_ms is None or t_ms - heard_ms >= fail_ms) and (
            lost_tick_ms is None or t_ms - lost_tick_ms >= tick_ms
        ):
            ops.append(OP_LOST)
            lost_t.append(t_ms)
            chain.lost(t_s)
            lost_tick_ms = t_ms
        if t_ms >= next_get_ms and chain.tick_from is not None:
            asked(t_ms, chain.place(t_s), OP_GET)
            next_get_ms = t_ms + GET_EVERY_MS
        while pending and t_ms >= pending[0] + RECORD_DELAY_MS:
            shot_ms = pending.pop(0)
            asked(shot_ms, chain.place_at(shot_ms / MS_PER_S), OP_AT)
    finish_ms = (len(rendered.t) - 1) * MS_PER_S // RATE_HZ
    chain.finish(finish_ms / MS_PER_S)
    stops = [
        [
            round(s.start_s * MS_PER_S),
            round(s.end_s * MS_PER_S),
            s.place.lat_e7 - origin[0],
            s.place.lon_e7 - origin[1],
            -1.0 if math.isinf(s.place.accuracy_m) else s.place.accuracy_m,
        ]
        for s in chain.stops
    ]
    return {
        "ops": np.array(ops, dtype=np.uint8),
        "scales": np.array([ACCEL_LSB_PER_G, GYRO_LSB_PER_DPS_E1], dtype=np.int32),
        "origin": np.array(origin, dtype=np.int32),
        "imu_t_ms": np.array(imu_t, dtype=np.int32),
        "imu": np.array(imu, dtype=np.int16).reshape(-1, 6),
        "imu_gap": np.array(gap, dtype=np.uint8),
        "fix_t_ms": np.array([r[0] for r in rows[:at]], dtype=np.int32),
        "fix": np.array([r[1] for r in rows[:at]], dtype=np.int32).reshape(-1, 10),
        "lost_t_ms": np.array(lost_t, dtype=np.int32),
        "get_t_ms": np.array(get_t, dtype=np.int32),
        "finish_t_ms": np.array([finish_ms], dtype=np.int32),
        "decide": np.array(decide, dtype=np.int32).reshape(-1, 4),
        "place": np.array(place, dtype=np.int32).reshape(-1, 2),
        "figures": np.array(figures, dtype=np.float32).reshape(-1, 10),
        "stops": np.array(stops, dtype=np.float32).reshape(-1, 5),
    }


def emit(out_root: Path) -> list[Path]:
    """Every case of CASES and the negative control, plus tolerance.yaml, under out_root/nav."""
    cfg = NavConfig.load()
    folder = out_root / BLOCK
    written = []
    for k, scene in enumerate(CASES):
        path = folder / f"case_{k:03d}.gold"
        write_gold(path, case(scene, cfg))
        written.append(path)
    longer = dataclasses.replace(cfg, steps={**cfg.steps, "len_base_cm": cfg.steps["len_base_cm"] + 1})
    path = folder / "case_neg_000.gold"
    write_gold(path, case(CASES[0], longer))
    written.append(path)
    (folder / "tolerance.yaml").write_text(TOLERANCE, encoding="utf-8")
    return written


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", type=Path, default=REPO_ROOT / "contracts" / "golden")
    for path in emit(parser.parse_args().out):
        print(f"wrote {path} ({path.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
