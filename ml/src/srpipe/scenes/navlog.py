"""Board raw positioning logs (KEHOACH 3.20): read a NAV file into IMU samples, NMEA sentences, temperatures and events,
each with the board's esp_timer time, as svc_sensors wrote them. The layout comes from the nav.log section of
contracts/sensing.yaml. Run: python -m srpipe.scenes.navlog <file.nav> prints what a file holds.
"""

from __future__ import annotations

import argparse
import struct
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

from srpipe.core.config import load_yaml
from srpipe.dsp.nav import SENSING
from srpipe.dsp.nav.fuse import Fix

STRUCT = {"u8": "B", "u16": "H", "u32": "I", "u64": "Q", "i16": "h"}
US_PER_S = 1_000_000


def _layout(fields: list[dict]) -> struct.Struct:
    return struct.Struct("<" + "".join(STRUCT[f["type"]] for f in fields))


@dataclass
class NavLog:
    """One NAV file: the header's fields, then every record in time order."""

    header: dict
    imu_t_us: np.ndarray  # each sample's time; a batch ends at its drain
    accel: np.ndarray  # counts, n x 3
    gyro: np.ndarray  # counts, n x 3
    gap_before: np.ndarray  # the sample opens a batch flagged after lost samples
    nmea: list[tuple[int, str]] = field(default_factory=list)
    temps: list[tuple[int, int]] = field(default_factory=list)
    events: list[tuple[int, int, int, int]] = field(default_factory=list)


def read(path: Path) -> NavLog:
    """Read a whole NAV file; raises ValueError on a file that is not one."""
    log = load_yaml(SENSING)["nav"]["log"]
    header_s, record_s = _layout(log["header"]), _layout(log["record"])
    imu_s, nmea_s, event_s, temp_s = (_layout(log[k]) for k in ("imu", "nmea", "event", "temp"))
    raw = path.read_bytes()
    names = [f["name"] for f in log["header"]]
    header = dict(zip(names, header_s.unpack_from(raw, 0), strict=True))
    if header["magic"] != int.from_bytes(log["magic"].encode("ascii"), "little") or header["version"] != log["version"]:
        raise ValueError(f"{path}: not a version {log['version']} NAV file")
    types = log["types"]
    at = header["header_bytes"]
    times, samples, gaps = [], [], []
    nmea, temps, events = [], [], []
    while at + record_s.size <= len(raw):
        kind, _, size = record_s.unpack_from(raw, at)
        at += record_s.size
        payload = raw[at : at + size]
        at += size
        if len(payload) < size:
            break
        if kind == types["imu"]:
            t_us, period_us, count, flags = imu_s.unpack_from(payload, 0)
            block = np.frombuffer(payload, dtype="<i2", offset=imu_s.size, count=count * 6).reshape(count, 6)
            times.append(t_us - (count - 1 - np.arange(count, dtype=np.int64)) * period_us)
            samples.append(block)
            gap = np.zeros(count, dtype=bool)
            gap[0] = bool(flags & log["imu_flag_gap"])
            gaps.append(gap)
        elif kind == types["nmea"]:
            (t_us,) = nmea_s.unpack_from(payload, 0)
            nmea.append((t_us, payload[nmea_s.size :].decode("ascii", "replace")))
        elif kind == types["temp"]:
            t_us, temp_ce1, _, _ = temp_s.unpack_from(payload, 0)
            temps.append((t_us, temp_ce1))
        elif kind == types["event"]:
            t_us, code, _, a, b, _ = event_s.unpack_from(payload, 0)
            events.append((t_us, code, a, b))
    block = np.concatenate(samples) if samples else np.zeros((0, 6), dtype="<i2")
    return NavLog(
        header=header,
        imu_t_us=np.concatenate(times) if times else np.zeros(0, dtype=np.int64),
        accel=block[:, :3].astype(np.int16),
        gyro=block[:, 3:].astype(np.int16),
        gap_before=np.concatenate(gaps) if gaps else np.zeros(0, dtype=bool),
        nmea=nmea,
        temps=temps,
        events=events,
    )


KNOT_M_S = 0.514444


def _checksum_ok(line: str) -> bool:
    if not line.startswith("$") or len(line) < 4 or line[-3] != "*":
        return False
    total = 0
    for ch in line[1:-3]:
        total ^= ord(ch)
    return f"{total:02X}" == line[-2:].upper()


def _degrees_e7(value: str, hemisphere: str) -> int:
    v = float(value)
    degrees = int(v / 100.0)
    out = round((degrees + (v - degrees * 100.0) / 60.0) * 1e7)
    return -out if hemisphere in ("S", "W") else out


def _utc_s(hhmmss: str, ddmmyy: str) -> float | None:
    import calendar

    if len(hhmmss) < 6 or len(ddmmyy) != 6:
        return None
    try:
        day, month, yy = int(ddmmyy[0:2]), int(ddmmyy[2:4]), int(ddmmyy[4:6])
        seconds = calendar.timegm((2000 + yy, month, day, int(hhmmss[0:2]), int(hhmmss[2:4]), 0, 0, 0, 0))
        return seconds + float(hhmmss[4:])
    except ValueError:
        return None


def fixes(log: NavLog) -> list[Fix]:
    """Each RMC with a fix whose latest GGA passed the GPS gates of contracts/sensing.yaml, at its epoch on esp_timer.

    The epoch is the RMC's UTC moved onto esp_timer by the smallest lag any RMC of the file was heard with, as sys_time
    takes its offset (KEHOACH 3.19)."""
    gps = load_yaml(SENSING)["gps"]
    found, gga = [], None
    for heard_us, line in log.nmea:
        if not _checksum_ok(line):
            continue
        fields = line[:-3].split(",")
        kind = fields[0][3:]
        if kind == "GGA" and len(fields) > 10:
            gga = fields
        elif kind == "RMC" and len(fields) > 9 and fields[2] == "A" and gga is not None:
            utc = _utc_s(fields[1], fields[9])
            sats = int(gga[7] or 0)
            hdop = float(gga[8] or 99.0)
            if utc is None or sats < gps["satellites_min"] or hdop * 10 > gps["hdop_e1_max"]:
                continue
            speed = float(fields[7]) * KNOT_M_S if fields[7] else None
            course = float(fields[8]) if fields[8] else None
            alt = float(gga[9]) if gga[9] and gga[10] == "M" else None
            found.append(
                (
                    heard_us,
                    utc,
                    _degrees_e7(fields[3], fields[4]),
                    _degrees_e7(fields[5], fields[6]),
                    hdop,
                    sats,
                    speed,
                    course,
                    alt,
                )
            )
    if not found:
        return []
    offset_us = min(h - u * US_PER_S for h, u, *_ in found)
    return [
        Fix(
            t_s=(u * US_PER_S + offset_us) / US_PER_S,
            lat_e7=lat,
            lon_e7=lon,
            hdop=hdop,
            satellites=sats,
            speed_m_s=spd,
            course_deg=crs,
            alt_m=alt,
        )
        for _, u, lat, lon, hdop, sats, spd, crs, alt in found
    ]


def replay(log: NavLog, cfg=None, every_s: float = 1.0):
    """Run dsp.nav.chain over a log in the order the board heard everything; the place every every_s seconds."""
    from srpipe.dsp.nav import NavConfig
    from srpipe.dsp.nav.chain import Chain

    cfg = cfg or NavConfig.load()
    chain = Chain(cfg, log.header["accel_lsb_per_g"], log.header["gyro_lsb_per_dps_e1"] / 10.0)
    pending = sorted(fixes(log), key=lambda f: f.t_s)
    latency_s = cfg.fuse["fix_latency_ms"] / 1000.0
    fail_s, tick_s = float(cfg.imu["fail_s"]), cfg.tick_ms / 1000.0
    out, next_s, at, heard_s = [], None, 0, None

    def fixes_until(t_s: float) -> None:
        nonlocal at
        # A fix reaches the filter once its RMC is heard: its epoch plus the receiver's lag.
        while at < len(pending) and pending[at].t_s + latency_s <= t_s:
            chain.fix(pending[at])
            at += 1

    for i in range(len(log.imu_t_us)):
        t_s = log.imu_t_us[i] / US_PER_S
        # A silence past nav.imu.fail_s is a lost IMU: do_task ticks on without samples.
        lost_s = heard_s + fail_s if heard_s is not None else t_s
        while lost_s < t_s:
            fixes_until(lost_s)
            chain.lost(lost_s)
            lost_s += tick_s
        fixes_until(t_s)
        chain.imu(t_s, log.accel[i], log.gyro[i], bool(log.gap_before[i]))
        heard_s = t_s
        if next_s is None or t_s >= next_s:
            out.append(chain.place(t_s))
            next_s = t_s + every_s
    if heard_s is not None:
        chain.finish(heard_s)
    return chain, out


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("files", nargs="+", type=Path)
    for path in parser.parse_args().files:
        log = read(path)
        span_s = (log.imu_t_us[-1] - log.imu_t_us[0]) / US_PER_S if len(log.imu_t_us) > 1 else 0.0
        rate = (len(log.imu_t_us) - 1) / span_s if span_s > 0 else 0.0
        print(
            f"{path.name}: boot {log.header['boot']} file {log.header['file_seq']}, {len(log.imu_t_us)} samples over "
            f"{span_s:.1f} s ({rate:.2f} Hz), {int(log.gap_before.sum())} gaps, {len(log.nmea)} sentences, "
            f"{len(log.temps)} temperatures, {len(log.events)} events"
        )


if __name__ == "__main__":
    main()
