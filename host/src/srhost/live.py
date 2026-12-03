"""Watch the boards live: state, health, direction, voice flag, level, the speakers a board keeps, and events as they
arrive with the speaker each command was checked against (KEHOACH 3.17, 4.6, 7.7).

On a terminal each frame is written over the last; piped, one line a message. Board C's pictures and boxes land under
the data root (srhost.vision); a board online gets this PC's clock as SET_TIME, then once a clock window (KEHOACH 3.19).
Run: uv run python -m srhost.live [--device <deviceId>] [--jsonl <file>]
"""

from __future__ import annotations

import argparse
import json
import logging
import shutil
import sys
import threading
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime, tzinfo
from pathlib import Path

from srhost.config import ConfigError, mqtt_config, record_config
from srhost.generated import topics
from srhost.generated.vision import CLOCK_WINDOW_S
from srhost.mqtt_rx import JsonlLog, Message, Receiver
from srhost.speakers import ENROL_COMMANDS
from srhost.vision import IMAGES_DIR, Assembler, ack_through, describe_boxes, describe_record, keep, stem_of

REFRESH_S = 0.2
BROKER_HINT_S = 5.0  # past this the broker is likely not running
EVENTS_SHOWN = 8
REORDER_HOPS = 256  # how far xac_task can hold a COMMAND back
KEPT_SHOWN = 6  # a journal's pictures, boxes, note and record
BAR_WIDTH = 20
LEVEL_FLOOR_DBFS = -90
DOA_MAX_DEG = 180
PERMILLE = 1000
KIB = 1024
E7 = 1e7
E1 = 10
MG_PER_G = 1000
MS_PER_S = 1000
CLEAR = "\x1b[H\x1b[2J"
HOME = "\x1b[H"
ERASE_LINE = "\x1b[K"
ERASE_BELOW = "\x1b[J"
OFFLINE = "OFFLINE"
ONLINE = "ONLINE"


@dataclass
class Board:
    """The latest of each kind of message from one device."""

    status: dict | None = None
    heartbeat: dict | None = None
    telemetry: dict | None = None
    sensors: dict | None = None
    roster: dict | None = None
    events: deque[Message] = field(default_factory=lambda: deque(maxlen=EVENTS_SHOWN))
    rejected: int = 0
    last_error: str | None = None
    seen_monotonic: float = 0.0


def add_event(events: deque[Message], message: Message) -> None:
    """Keep decisions in seq order: xac_task can let a COMMAND out after the next sentence's REJECT (KEHOACH 3.17)."""
    seq = message.payload.get("seq", 0)
    items = list(events)
    at = len(items)
    while seq > 0 and at > 0 and 0 < items[at - 1].payload.get("seq", 0) - seq < REORDER_HOPS:
        at -= 1
    items.insert(at, message)
    events.clear()
    events.extend(items)


def bar(value: float, low: float, high: float, width: int = BAR_WIDTH) -> str:
    filled = round(width * min(max((value - low) / (high - low), 0.0), 1.0))
    return "█" * filled + "░" * (width - filled)


def doa_track(doa_deg: int, width: int = BAR_WIDTH) -> str:
    if doa_deg < 0:
        return "·" * width
    at = round((width - 1) * doa_deg / DOA_MAX_DEG)
    return "·" * at + "|" + "·" * (width - 1 - at)


def roster_names(roster: dict | None) -> dict[str, str]:
    return {p["id"]: p["name"] for p in roster["speakers"]} if roster else {}


def describe_speaker(event: dict, names: dict[str, str] | None = None) -> str:
    """The speaker part of an event, named as the board's roster names them: who an enrolment counts for and how far
    it is, or the closest voiceprint's person with its cosine; empty without one."""
    if "speakerId" not in event:
        return ""
    who = event["speakerId"]
    if names and who in names:
        who += f" {names[who]}"
    if "enrolCount" in event:
        return f" · enrolling {who} {event['enrolCount']}/{ENROL_COMMANDS}"
    cosine = f" {event['speakerPermille'] / PERMILLE:.2f}" if "speakerPermille" in event else ""
    return f" · speaker {who}{cosine}"


def local_clock(rx_utc: str, tz: tzinfo | None = None) -> str:
    """HH:MM:SS of an ISO receive time on this machine's clock, or on tz."""
    return datetime.fromisoformat(rx_utc).astimezone(tz).strftime("%H:%M:%S")


def describe_event(message: Message, names: dict[str, str] | None = None) -> str:
    event = message.payload or {}
    kind = event.get("kind")
    clock = local_clock(message.rx_utc)
    if message.kind == "detections":
        return f"{clock} DETECT {describe_boxes(event)}"
    if kind == "CAPTURE":
        kept = "saved" if event["saved"] else "not saved"
        return f"{clock} CAPTURE {stem_of(event['boot'], event['captureSeq'])} {event['imageBytes']} bytes, {kept}"
    if kind == "WAKE":
        text = f"WAKE score {event['scorePermille'] / PERMILLE:.2f}"
    elif kind == "COMMAND":
        text = (
            f"COMMAND {event['commandId']} score {event['scorePermille'] / PERMILLE:.2f}"
            f" margin {event['marginPermille'] / PERMILLE:.2f}"
        )
    else:
        text = f"{kind} {event.get('code', '')}"
        if event.get("commandId"):
            text += f" {event['commandId']}"
    text += describe_speaker(event, names)
    if event.get("doaDeg", -1) >= 0:
        text += f" at {event['doaDeg']}°"
    return f"{clock} {text}"


def describe_roster(roster: dict) -> str:
    """The speakers a board keeps, whether each has a voiceprint, and the enrolment under way."""
    people = ", ".join(
        f"{p['id']} {p['name']} ({'enrolled' if p['enrolled'] else 'no voiceprint'})" for p in roster["speakers"]
    )
    text = f"v{roster['version']} check {'on' if roster['check'] else 'off'}: {people or 'nobody'}"
    if "enrollingId" in roster:
        text += f"; enrolling {roster['enrollingId']} {roster.get('enrolCount', 0)}/{ENROL_COMMANDS}"
    return text


def describe_heartbeat(hb: dict) -> str:
    drops = " ".join(
        f"{name} {hb[key]}"
        for name, key in (
            ("dma", "dmaOverflows"),
            ("frames", "framesDropped"),
            ("clean", "cleanDropped"),
            ("events", "eventsDropped"),
            ("stream", "streamDropped"),
        )
        if key in hb
    )
    text = (
        f"up {hb['uptimeS']} s  internal {hb['heapInternalFree'] / KIB:.1f} KiB"
        f" (min {hb['heapInternalMin'] / KIB:.1f})  dropped: {drops}"
    )
    if "rssiDbm" in hb:
        text += f"  rssi {hb['rssiDbm']} dBm"
    return text


def describe_sensors(sensors: dict, tz: tzinfo | None = None) -> str:
    gps, ir = sensors["gps"], sensors["ir"]
    if gps["hasFix"]:
        place = f"{gps['latE7'] / E7:.5f} {gps['lonE7'] / E7:.5f}, {gps['satellites']} satellites"
        if "hdopE1" in gps:
            place += f", hdop {gps['hdopE1'] / E1:.1f}"
        if gps.get("mode") == "E":
            place += ", estimated"
    else:
        place = "no antenna" if gps["antennaOpen"] else f"no fix, {gps['inView']} in view"
    text = f"gps {place}  ir {'ON' if ir['active'] else 'off'}, {ir['hits']} hits"
    if "utcMs" in sensors:
        board_clock = datetime.fromtimestamp(sensors["utcMs"] / MS_PER_S, UTC).astimezone(tz)
        text += f"  clock {board_clock.strftime('%H:%M:%S')}"
    if "motion" in sensors:
        motion = sensors["motion"]
        accel = " ".join(f"{mg / MG_PER_G:+.2f}" for mg in motion["accelMg"])
        text += f"  accel {accel} g  {motion['tempCE1'] / E1:.1f} C"
    if "adc" in sensors:
        text += "  adc " + " ".join(str(mv) for mv in sensors["adc"]["channelsMv"]) + " mV"
    return text


def describe_sample(telemetry: dict) -> str:
    sample = telemetry["samples"][-1]
    return (
        f"{telemetry['state']:<7} doa {doa_track(sample['doaDeg'])} {sample['doaDeg']:>4}° conf {sample['doaConf']:>3}"
        f"  vad {'●' if sample['vad'] else '○'}  level {bar(sample['levelDbfs'], LEVEL_FLOOR_DBFS, 0)}"
        f" {sample['levelDbfs']:>4} dBFS  gain {sample['gainDb']:+d} dB"
    )


Publish = Callable[[str, str, int], None]


def set_time_command(utc_ms: int) -> str:
    """down/cmd that hands a board this PC's clock, Unix ms."""
    return json.dumps({"op": "SET_TIME", "utcMs": utc_ms})


class ClockSender:
    """Sends SET_TIME to a board as it comes online, then once a clock window while it stays online; on_status runs
    on the MQTT thread, tick on main."""

    def __init__(self, publish: Publish, now_ms: Callable[[], int] | None = None) -> None:
        self._publish = publish
        self._now_ms = now_ms or (lambda: time.time_ns() // 1_000_000)
        self._sent_monotonic: dict[str, float] = {}
        self._lock = threading.Lock()

    def _send(self, device: str, now_monotonic: float) -> None:
        spec = topics.BY_ID["cmd"]
        self._publish(spec.build(device), set_time_command(self._now_ms()), spec.qos)
        self._sent_monotonic[device] = now_monotonic

    def on_status(self, device: str, state: str | None, now_monotonic: float | None = None) -> None:
        now_monotonic = now_monotonic if now_monotonic is not None else time.monotonic()
        with self._lock:
            if state == ONLINE:
                self._send(device, now_monotonic)
            else:
                self._sent_monotonic.pop(device, None)

    def tick(self, now_monotonic: float | None = None) -> None:
        now_monotonic = now_monotonic if now_monotonic is not None else time.monotonic()
        with self._lock:
            for device, sent in list(self._sent_monotonic.items()):
                if now_monotonic - sent >= CLOCK_WINDOW_S:
                    self._send(device, now_monotonic)


class View:
    """Folds messages into per-device state and renders it; update runs on the MQTT thread, render on main."""

    def __init__(self) -> None:
        self._boards: dict[str, Board] = {}
        self._lock = threading.Lock()
        self.stray = 0
        self.kept: deque[str] = deque(maxlen=KEPT_SHOWN)

    def note_kept(self, lines: list[str]) -> None:
        with self._lock:
            self.kept.extend(lines)

    def update(self, message: Message) -> None:
        with self._lock:
            if message.device is None:
                self.stray += 1
                return
            board = self._boards.setdefault(message.device, Board())
            board.seen_monotonic = time.monotonic()
            if message.rejected:
                board.rejected += 1
                board.last_error = message.error
            elif message.kind in ("event", "detections"):
                add_event(board.events, message)
            elif message.kind == "roster":
                board.roster = message.payload
            elif message.kind in ("status", "heartbeat", "telemetry", "sensors"):
                setattr(board, message.kind, message.payload)

    def render(self, now_monotonic: float | None = None) -> list[str]:
        now_monotonic = now_monotonic if now_monotonic is not None else time.monotonic()
        with self._lock:
            if not self._boards:
                return ["waiting for a board…"]
            lines: list[str] = []
            for device, board in sorted(self._boards.items()):
                status = board.status or {}
                if status.get("state") == OFFLINE:
                    lines.append(f"{device}  {OFFLINE}  fw {status.get('fw', '?')}")
                    continue
                lines.append(
                    f"{device}  {status.get('state', '?')}  fw {status.get('fw', '?')}"
                    f"  seen {now_monotonic - board.seen_monotonic:.0f} s ago"
                )
                if board.heartbeat:
                    lines.append(f"  health  {describe_heartbeat(board.heartbeat)}")
                if board.telemetry:
                    lines.append(f"  front   {describe_sample(board.telemetry)}")
                if board.sensors:
                    lines.append(f"  sensors {describe_sensors(board.sensors)}")
                if board.roster:
                    lines.append(f"  speakers {describe_roster(board.roster)}")
                names = roster_names(board.roster)
                lines.extend(f"  event   {describe_event(e, names)}" for e in reversed(board.events))
                if board.rejected:
                    lines.append(f"  REJECTED {board.rejected} payloads, last: {board.last_error}")
            if self.stray:
                lines.append(f"{self.stray} messages on topics outside the contract")
            lines.extend(f"kept  {line}" for line in self.kept)
            return lines

    def names(self, device: str | None) -> dict[str, str]:
        with self._lock:
            board = self._boards.get(device) if device else None
            return roster_names(board.roster if board else None)


def link_text(connected: bool, waited_s: float) -> str:
    """The broker link as the header says it; a wait past BROKER_HINT_S names the likely cause."""
    if connected:
        return "connected"
    return f"connecting for {waited_s:.0f} s" + (" - make broker-up?" if waited_s > BROKER_HINT_S else "")


def frame_of(lines: list[str], columns: int, rows: int) -> str:
    """One frame to write over the last, cropped so it neither wraps nor scrolls; clearing first would flicker."""
    body = "".join(f"{line[: columns - 1]}{ERASE_LINE}\n" for line in lines[: rows - 1])
    return f"{HOME}{body}{ERASE_BELOW}"


def one_line(message: Message, names: dict[str, str] | None = None) -> str:
    if message.rejected:
        return f"{message.rx_utc} {message.topic} REJECTED {message.error}"
    if message.kind in ("event", "detections"):
        return f"{message.device} event {describe_event(message, names)}"
    if message.kind == "image":
        return f"{message.device} image chunk {len(message.body or b'')} bytes"
    if message.kind == "heartbeat":
        return f"{message.device} health {describe_heartbeat(message.payload)}"
    if message.kind == "telemetry":
        return f"{message.device} front {describe_sample(message.payload)}"
    if message.kind == "roster":
        return f"{message.device} speakers {describe_roster(message.payload)}"
    if message.kind == "sensors":
        return f"{message.device} sensors {describe_sensors(message.payload)}"
    if message.kind == "record":
        return f"{message.device} record {describe_record(message.payload)}"
    return f"{message.device} {message.kind} {message.payload}"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--device", help="one deviceId; every board otherwise")
    parser.add_argument("--jsonl", type=Path, help="also append every message to this file")
    args = parser.parse_args(argv)
    redraw = sys.stdout.isatty()
    logging.basicConfig(level=logging.ERROR if redraw else logging.INFO, format="%(asctime)s %(message)s")
    try:
        cfg = mqtt_config()
        assembler = Assembler(record_config().data_root / IMAGES_DIR)
    except ConfigError as err:
        print(f"live: {err}", file=sys.stderr)
        return 2
    view = View()
    sink = JsonlLog(args.jsonl) if args.jsonl else None

    clock: ClockSender | None = None

    def on_message(message: Message) -> None:
        view.update(message)
        if clock and message.kind == "status" and message.device and not message.rejected:
            clock.on_status(message.device, message.payload.get("state"))
        if sink:
            sink(message)
        kept = keep(assembler, message)
        view.note_kept(kept)
        if not redraw:
            print(one_line(message, view.names(message.device)), flush=True)
            for line in kept:
                print(line, flush=True)

    receiver = Receiver(cfg, on_message, args.device)
    assembler.ack = ack_through(receiver)
    clock = ClockSender(receiver.publish)
    receiver.start()
    shown = ""
    down_since: float | None = None
    if redraw:
        print(CLEAR, end="", flush=True)
    try:
        while True:
            clock.tick()
            if redraw:
                up = receiver.connected.is_set()
                down_since = None if up else (down_since or time.monotonic())
                link = link_text(up, 0.0 if down_since is None else time.monotonic() - down_since)
                lost = f"  {receiver.failed} not saved, see the log" if receiver.failed else ""
                header = f"broker {cfg.host}:{cfg.port} {link}{lost}  (Ctrl-C quits)"
                size = shutil.get_terminal_size()
                frame = frame_of([header, "", *view.render()], size.columns, size.lines)
                if frame != shown:
                    print(frame, end="", flush=True)
                    shown = frame
            time.sleep(REFRESH_S)
    except KeyboardInterrupt:
        pass
    finally:
        receiver.stop()
        if sink:
            sink.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
