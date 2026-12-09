"""Scores of dsp_nav on a labelled scene and the levels of KEHOACH 3.20: horizontal error, photos at stops against the
stop's GPS mean, the motion state against the truth, how fast walks, stops and rides are named, steps on vehicles, the
drift of an outage, the heading after a start on the move, the bend of looking around, and whether the reported
accuracy holds the error.
"""

from __future__ import annotations

import dataclasses
import math
from collections import Counter
from dataclasses import dataclass

import numpy as np

from srpipe.dsp.nav import NavConfig
from srpipe.dsp.nav.chain import RESTING, Chain
from srpipe.dsp.nav.steps import Motion
from srpipe.scenes.walk import ACCEL_LSB_PER_G, GYRO_LSB_PER_DPS, RATE_HZ, Scene, render

RECORD_DELAY_S = 2.0  # svc_capture builds the record this long after
GAITS = (Motion.WALK, Motion.RUN)
MOVING = (Motion.WALK, Motion.RUN, Motion.RIDE, Motion.MOVE)
SAMPLE_EVERY_S = 1.0


@dataclass
class SceneScore:
    name: str
    mean_m: float
    p68_m: float
    p95_m: float
    max_m: float
    fix_s: int  # seconds with a place
    inside_r68: float  # share of seconds inside the reported 68 % radius
    photos: list[tuple[float, float]]  # each photo's error and its stop's GPS-mean error, m
    confusion: Counter  # (truth, reported) -> seconds
    state_ok: float
    resting: bool  # the whole scene rests
    false_moves: int  # moving states begun while the truth rests
    start_steps: list[int]  # steps a walk took to be named
    stop_s: list[float]  # seconds a stop took to be named
    ride_s: list[float]  # seconds a ride took to be named once fast
    ride_steps: int | None  # steps counted on a vehicle; None without one
    outages: list[tuple[float, float]]  # walking outages: seconds, added error %
    boot: bool  # started on the move
    heading_late_deg: float | None  # azimuth error p95 from accept.heading_s on
    bend_m: float | None  # largest gap to the same scene without looking around
    steps_found: int
    steps_true: int
    azimuth_p68_deg: float | None
    refused: int

    def line(self) -> str:
        photos = ", ".join(f"{p:.1f}/{g:.1f}" for p, g in self.photos) or "-"
        azimuth = "-" if self.azimuth_p68_deg is None else f"{self.azimuth_p68_deg:.0f}°"
        return (
            f"{self.name:13} err mean {self.mean_m:5.1f} p68 {self.p68_m:5.1f} p95 {self.p95_m:5.1f}"
            f" max {self.max_m:6.1f} m"
            f" | in r68 {100 * self.inside_r68:3.0f}% | photos {photos} | state {100 * self.state_ok:3.0f}%"
            f" false {self.false_moves} | steps {self.steps_found}/{self.steps_true} | azimuth {azimuth}"
            f" | refused {self.refused}"
        )


def run(rendered, cfg: NavConfig):
    """The chain over a rendered scene as do_task drives it: places every second, and each capture's place."""
    chain = Chain(cfg, ACCEL_LSB_PER_G, GYRO_LSB_PER_DPS)
    latency_s = cfg.fuse["fix_latency_ms"] / 1000.0
    fail_s = float(cfg.imu["fail_s"])
    tick_s = cfg.tick_ms / 1000.0
    fixes = sorted(rendered.fixes, key=lambda f: f.t_s)
    pending = sorted(rendered.captures)
    places, photos = [], []
    at, next_s = 0, 0.0
    heard_s, lost_tick_s = -math.inf, -math.inf
    for i, t_s in enumerate(rendered.t):
        t_s = float(t_s)
        while at < len(fixes) and fixes[at].t_s + latency_s <= t_s:
            chain.fix(fixes[at])
            at += 1
        if rendered.imu_ok[i]:
            chain.imu(t_s, rendered.accel[i], rendered.gyro[i], bool(rendered.gap_before[i]))
            heard_s = t_s
        elif t_s - heard_s >= fail_s and t_s - lost_tick_s >= tick_s - 1e-9:
            chain.lost(t_s)
            lost_tick_s = t_s
        if t_s >= next_s and chain.tick_from is not None:
            places.append((i, chain.place(t_s)))
            next_s = t_s + SAMPLE_EVERY_S
        while pending and t_s >= pending[0] + RECORD_DELAY_S:
            shot = pending.pop(0)
            photos.append((round(shot * RATE_HZ), shot, chain.place_at(shot)))
    chain.finish(float(rendered.t[-1]))
    return chain, places, photos


def _error(rendered, i: int, place) -> float:
    east, north = rendered.plane.to_plane(place.lat_e7, place.lon_e7)
    return math.hypot(east - rendered.east[i], north - rendered.north[i])


def _runs(mask: np.ndarray) -> list[tuple[int, int]]:
    """Index ranges [start, end) where mask holds."""
    edges = np.diff(np.concatenate([[0], mask.astype(np.int8), [0]]))
    return list(zip(np.nonzero(edges == 1)[0], np.nonzero(edges == -1)[0], strict=True))


def _steps_heard(rendered) -> int:
    """Truth steps the IMU was there for: none can be counted while it is lost."""
    at = np.clip(np.round(rendered.step_t * RATE_HZ).astype(int), 0, len(rendered.t) - 1)
    return int(rendered.imu_ok[at].sum())


def _named(chain: Chain, from_s: float, states) -> float | None:
    """When the chain's state is first one of states at or after from_s."""
    current = None
    for t_s, state in chain.timeline:
        if t_s <= from_s:
            current = state
            continue
        if current in states:
            return from_s
        if state in states:
            return t_s
    return from_s if current in states else None


def _photos(rendered, chain: Chain, photos) -> list[tuple[float, float]]:
    resting = np.isin(rendered.motion, [int(m) for m in RESTING])
    out = []
    for i, shot, place in photos:
        if place is None or not place.has_fix:
            continue
        # The stop's closing place replaces a photo's own when it is surer: api does so on the stop's closing point.
        for stop in chain.stops:
            if stop.start_s <= shot <= stop.end_s and stop.place.has_fix and stop.place.accuracy_m < place.accuracy_m:
                place = stop.place
        start, end = next((s, e) for s, e in _runs(resting) if s <= i < e)
        inside = [f for f in rendered.fixes if rendered.t[start] <= f.t_s < rendered.t[end - 1]]
        if not inside:
            continue
        spots = np.array([rendered.plane.to_plane(f.lat_e7, f.lon_e7) for f in inside])
        mean_e, mean_n = spots.mean(axis=0)
        gps = math.hypot(mean_e - rendered.east[i], mean_n - rendered.north[i])
        out.append((_error(rendered, i, place), gps))
    return out


def _latencies(rendered, chain: Chain, cfg: NavConfig) -> tuple[list[int], list[float], list[float], int | None]:
    motion = rendered.motion
    starts, stops, rides = [], [], []
    for i in range(1, len(motion)):
        before, now = Motion(int(motion[i - 1])), Motion(int(motion[i]))
        t0 = float(rendered.t[i])
        if not rendered.imu_ok[max(i - 3 * RATE_HZ, 0) : i + 3 * RATE_HZ].all():
            continue
        if before in RESTING and now in GAITS:
            named = _named(chain, t0, GAITS)
            end = next((j for j in range(i, len(motion)) if Motion(int(motion[j])) not in GAITS), len(motion))
            limit = float(rendered.t[end - 1])
            taken = rendered.step_t[(rendered.step_t >= t0) & (rendered.step_t <= (named if named else limit))]
            starts.append(len(taken) if named is not None and named <= limit else 99)
        elif before in GAITS and now in RESTING:
            named = _named(chain, t0, RESTING)
            stops.append(named - t0 if named is not None else math.inf)
    riding = motion == int(Motion.RIDE)
    fast_m_s = cfg.motion["ride_cm_s"] / 100.0
    for start, end in _runs(riding):
        fast = np.nonzero(rendered.speed[start:end] >= fast_m_s)[0]
        if len(fast) == 0:
            continue
        t_fast = float(rendered.t[start + fast[0]])
        named = _named(chain, float(rendered.t[start]), (Motion.RIDE,))
        rides.append(max(0.0, named - t_fast) if named is not None else math.inf)
    ride_steps = None
    if riding.any():
        at = np.clip(np.round(np.array(chain.step_times) * RATE_HZ).astype(int), 0, len(motion) - 1)
        ride_steps = int(riding[at].sum()) if len(at) else 0
    return starts, stops, rides, ride_steps


def _outages(rendered, places) -> list[tuple[float, float]]:
    seconds = {round(rendered.t[i]): (i, p) for i, p in places}
    out = []
    for start, end in _runs(rendered.gps_off):
        if Motion(int(rendered.motion[start])) not in GAITS or Motion(int(rendered.motion[end - 1])) not in GAITS:
            continue
        first, last = seconds.get(round(rendered.t[start])), seconds.get(round(rendered.t[end - 1]))
        if first is None or last is None or not first[1].has_fix or not last[1].has_fix:
            continue
        walked = rendered.walked_m[end - 1] - rendered.walked_m[start]
        added = _error(rendered, last[0], last[1]) - _error(rendered, first[0], first[1])
        out.append(((end - start) / RATE_HZ, 100.0 * added / max(walked, 1e-9)))
    return out


def _bend(scene: Scene, places, cfg: NavConfig) -> float | None:
    if not any(s.look for s in scene.segments):
        return None
    twin = dataclasses.replace(scene, segments=tuple(dataclasses.replace(s, look=False) for s in scene.segments))
    rendered = render(twin)
    _, twin_places, _ = run(rendered, cfg)
    theirs = {i: p for i, p in twin_places}
    gaps = []
    for i, place in places:
        other = theirs.get(i)
        if place.has_fix and other is not None and other.has_fix:
            a = rendered.plane.to_plane(place.lat_e7, place.lon_e7)
            b = rendered.plane.to_plane(other.lat_e7, other.lon_e7)
            gaps.append(math.hypot(a[0] - b[0], a[1] - b[1]))
    return max(gaps) if gaps else None


def score(scene: Scene, rendered, cfg: NavConfig) -> SceneScore:
    chain, places, photos = run(rendered, cfg)
    errors, inside, azimuths, late = [], [], [], []
    confusion: Counter = Counter()
    matches, false_moves, was_moving = [], 0, False
    heading_s = float(cfg.accept["heading_s"])
    for i, place in places:
        truth = Motion(int(rendered.motion[i]))
        named = place.motion
        confusion[(truth.name, named.name if named is not None else "LOST")] += 1
        same = named == truth or (truth in RESTING and named in RESTING)
        matches.append(same)
        # A false move starts while the wearer rests; a stop named late is a latency, not one.
        moving = named in MOVING
        false_moves += int(moving and not was_moving and truth in RESTING)
        was_moving = moving
        if not place.has_fix:
            continue
        error = _error(rendered, i, place)
        errors.append(error)
        inside.append(error <= place.accuracy_m)
        if place.azimuth_deg is not None:
            off = abs((place.azimuth_deg - rendered.azimuth_deg[i] + 180.0) % 360.0 - 180.0)
            azimuths.append(off)
            if rendered.t[i] >= heading_s:
                late.append(off)
    starts, stops, rides, ride_steps = _latencies(rendered, chain, cfg)
    pct = lambda q: float(np.percentile(errors, q)) if errors else math.nan  # noqa: E731
    return SceneScore(
        name=scene.name,
        mean_m=float(np.mean(errors)) if errors else math.nan,
        p68_m=pct(68),
        p95_m=pct(95),
        max_m=float(np.max(errors)) if errors else math.nan,
        fix_s=len(errors),
        inside_r68=float(np.mean(inside)) if inside else math.nan,
        photos=_photos(rendered, chain, photos),
        confusion=confusion,
        state_ok=float(np.mean(matches)) if matches else math.nan,
        resting=bool(np.isin(rendered.motion, [int(m) for m in RESTING]).all()),
        false_moves=false_moves,
        start_steps=starts,
        stop_s=stops,
        ride_s=rides,
        ride_steps=ride_steps,
        outages=_outages(rendered, places),
        boot=Motion(int(rendered.motion[0])) in GAITS,
        heading_late_deg=float(np.percentile(late, 95)) if late else None,
        bend_m=_bend(scene, places, cfg),
        steps_found=chain.step_count,
        steps_true=_steps_heard(rendered),
        azimuth_p68_deg=float(np.percentile(azimuths, 68)) if azimuths else None,
        refused=chain.fuse.refused,
    )


def accept(scores: list[SceneScore], cfg: NavConfig) -> list[tuple[bool, str]]:
    """Every level of KEHOACH 3.20 the scores reach or miss, one line each."""
    a = cfg.accept
    out: list[tuple[bool, str]] = []
    for s in scores:
        if s.resting:
            out.append((s.false_moves <= a["false_moves"], f"{s.name}: {s.false_moves} false moves"))
        if s.start_steps:
            out.append((max(s.start_steps) <= a["start_steps"], f"{s.name}: walks named by step {s.start_steps}"))
        if s.stop_s:
            stops = ", ".join(f"{x:.1f}" for x in s.stop_s)
            out.append((max(s.stop_s) <= a["stop_s"], f"{s.name}: stops named after {stops} s"))
        if s.ride_s:
            rides = ", ".join(f"{x:.1f}" for x in s.ride_s)
            out.append((max(s.ride_s) <= a["ride_s"], f"{s.name}: rides named after {rides} s"))
        if s.ride_steps is not None:
            out.append((s.ride_steps <= a["ride_steps"], f"{s.name}: {s.ride_steps} steps on the vehicle"))
        for length, added in s.outages:
            if length >= a["outage_s"]:
                out.append((added <= a["outage_drift_pct"], f"{s.name}: a {length:.0f} s outage adds {added:.1f} %"))
        if s.boot and s.heading_late_deg is not None:
            ok = s.heading_late_deg <= a["heading_deg"]
            out.append((ok, f"{s.name}: azimuth p95 {s.heading_late_deg:.1f}° from {a['heading_s']} s"))
        if s.bend_m is not None:
            out.append(
                (s.bend_m <= a["look_bend_cm"] / 100.0, f"{s.name}: looking around bends the track {s.bend_m:.1f} m")
            )
        if s.steps_true:
            off = 100.0 * abs(s.steps_found - s.steps_true) / s.steps_true
            out.append((off <= a["steps_pct"], f"{s.name}: steps {s.steps_found}/{s.steps_true}"))
    placed = sum(s.fix_s for s in scores)
    if placed >= a["r68_min_s"]:
        # Pooled: a scene holds only a few draws of the GPS's slow error, all its seconds together many.
        share = 100.0 * sum(s.inside_r68 * s.fix_s for s in scores if s.fix_s) / placed
        ok = a["r68_min_pct"] <= share <= a["r68_max_pct"]
        out.append((ok, f"{share:.0f} % of {placed} placed seconds lie inside the reported 68 % radius"))
    photos = [p for s in scores for p in s.photos]
    if photos:
        photo, gps = float(np.mean([p for p, _ in photos])), float(np.mean([g for _, g in photos]))
        ok = photo <= gps + a["photo_margin_cm"] / 100.0
        out.append(
            (ok, f"{len(photos)} photos at stops off {photo:.2f} m on average, the stops' GPS means {gps:.2f} m")
        )
    return out
