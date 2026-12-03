"""live folds each kind of message into the right line and shows what was rejected."""

from __future__ import annotations

import json
import threading
from datetime import UTC, timedelta, timezone

from srhost import live, mqtt_rx
from srhost.speakers import ENROL_COMMANDS
from test_mqtt_rx import DEVICE, HEARTBEAT, TELEMETRY

RX_UTC = "2026-09-26T11:02:03.000+00:00"


def message(kind: str, payload: dict | bytes, device: str = DEVICE) -> mqtt_rx.Message:
    raw = payload if isinstance(payload, bytes) else json.dumps(payload).encode()
    return mqtt_rx.parse(f"sr/{device}/up/{kind}", raw, rx_utc=RX_UTC)


def test_an_event_shows_the_time_it_came_on_the_viewers_clock() -> None:
    assert live.local_clock(RX_UTC, timezone(timedelta(hours=7))) == "18:02:03"
    assert live.local_clock(RX_UTC, UTC) == "11:02:03"


def test_an_empty_view_says_it_waits() -> None:
    assert live.View().render() == ["waiting for a board…"]


SENSORS = {
    "deviceId": DEVICE,
    "boot": 48,
    "uptimeS": 120,
    "gps": {"hasFix": False, "latE7": 0, "lonE7": 0, "satellites": 0, "inView": 3, "antennaOpen": True},
    "ir": {"active": True, "hits": 4},
    "motion": {"accelMg": [-125, -990, 54], "gyroDpsE1": [28, 30, -9], "tempCE1": 317},
    "adc": {"channelsMv": [1200, 0, 3, 3300]},
}


def test_the_sensors_line_reads_every_device() -> None:
    assert live.one_line(message("sensors", SENSORS)) == (
        f"{DEVICE} sensors gps no antenna  ir ON, 4 hits  accel -0.12 -0.99 +0.05 g  31.7 C  adc 1200 0 3 3300 mV"
    )


def test_a_device_left_out_of_the_report_leaves_its_part_out_of_the_line() -> None:
    report = {key: SENSORS[key] for key in ("deviceId", "boot", "uptimeS", "ir")}
    report["gps"] = {**SENSORS["gps"], "hasFix": True, "latE7": 210285000, "lonE7": 1058542000, "satellites": 7}
    assert live.describe_sensors(report) == "gps 21.02850 105.85420, 7 satellites  ir ON, 4 hits"


def test_a_fix_shows_its_hdop_and_an_estimated_one_says_so() -> None:
    report = {key: SENSORS[key] for key in ("deviceId", "boot", "uptimeS", "ir")}
    fix = {"hasFix": True, "latE7": 210285000, "lonE7": 1058542000, "satellites": 4, "hdopE1": 255, "mode": "E"}
    report["gps"] = {**SENSORS["gps"], **fix}
    assert live.describe_sensors(report) == (
        "gps 21.02850 105.85420, 4 satellites, hdop 25.5, estimated  ir ON, 4 hits"
    )


def test_a_board_with_the_time_shows_its_clock() -> None:
    report = {**SENSORS, "utcMs": 1794554866250}
    line = live.describe_sensors(report, timezone(timedelta(hours=7)))
    assert line.startswith("gps no antenna  ir ON, 4 hits  clock 14:27:46  accel")
    assert "clock" not in live.describe_sensors(SENSORS)


def test_an_offline_board_takes_one_line_whatever_it_left_behind() -> None:
    view = live.View()
    view.update(message("status", {"deviceId": DEVICE, "state": "OFFLINE", "fw": "0.1.0"}))
    view.update(message("speakers", {"deviceId": DEVICE, "version": 1, "check": False, "speakers": []}))
    assert view.render() == [f"{DEVICE}  OFFLINE  fw 0.1.0"]


def test_a_frame_stays_inside_the_window_and_never_clears_it() -> None:
    frame = live.frame_of(["a" * 50, "b", "c", "d"], columns=11, rows=4)
    rows = "".join(f"{row}{live.ERASE_LINE}\n" for row in ("a" * 10, "b", "c"))
    assert frame == f"{live.HOME}{rows}{live.ERASE_BELOW}"
    assert live.CLEAR not in frame


def test_each_kind_lands_on_its_line() -> None:
    view = live.View()
    view.update(message("status", {"deviceId": DEVICE, "state": "ONLINE", "fw": "0.1.0+8f3fa79"}))
    view.update(message("heartbeat", HEARTBEAT))
    view.update(message("telemetry", TELEMETRY))
    view.update(message("event", {"deviceId": DEVICE, "seq": 9, "kind": "WAKE", "scorePermille": 930, "doaDeg": 45}))
    view.update(
        message(
            "event",
            {
                "deviceId": DEVICE,
                "seq": 20,
                "kind": "COMMAND",
                "commandId": "bat_den",
                "scorePermille": 880,
                "marginPermille": 300,
            },
        )
    )
    text = "\n".join(view.render(now_monotonic=0.0))
    assert f"{DEVICE}  ONLINE  fw 0.1.0+8f3fa79" in text
    assert "up 12 s" in text and "dma 0" in text
    assert "LISTEN" in text and "vad ●" in text and "-30 dBFS" in text
    assert f"{live.local_clock(RX_UTC)} WAKE score 0.93 at 45°" in text
    assert text.index("COMMAND bat_den score 0.88 margin 0.30") < text.index("WAKE")


def test_rejected_payloads_are_counted_with_the_last_reason() -> None:
    view = live.View()
    view.update(message("heartbeat", b"{broken"))
    view.update(message("heartbeat", {**HEARTBEAT, "uptimeS": -1}))
    assert "REJECTED 2 payloads, last: heartbeat schema: uptimeS" in "\n".join(view.render())


def test_the_doa_marker_moves_across_the_track_and_hides_without_a_direction() -> None:
    assert live.doa_track(0).startswith("|")
    assert live.doa_track(180).endswith("|")
    assert "|" not in live.doa_track(-1)


def test_the_level_bar_is_clamped() -> None:
    assert live.bar(-200, -90, 0) == "░" * live.BAR_WIDTH
    assert live.bar(10, -90, 0) == "█" * live.BAR_WIDTH


def event(payload: dict) -> mqtt_rx.Message:
    return message("event", {"deviceId": DEVICE, **payload})


def test_each_checked_command_shows_its_speaker_and_each_refusal_or_enrolment_its_own() -> None:
    passed = event(
        {
            "seq": 30,
            "kind": "COMMAND",
            "commandId": "bat_den",
            "scorePermille": 978,
            "marginPermille": 130,
            "speakerId": "spk_001",
            "speakerPermille": 846,
        }
    )
    stopped = event(
        {
            "seq": 31,
            "kind": "REJECT",
            "code": "SPEAKER",
            "commandId": "tat_den",
            "speakerId": "spk_001",
            "speakerPermille": 743,
        }
    )
    enrolling = event(
        {
            "seq": 32,
            "kind": "REJECT",
            "code": "SPEAKER_ENROLLING",
            "commandId": "mo_cua",
            "speakerId": "spk_001",
            "enrolCount": 3,
        }
    )
    plain = event({"seq": 33, "kind": "REJECT", "code": "LOW_SCORE", "scorePermille": 700, "marginPermille": 20})
    assert live.describe_event(passed).endswith("COMMAND bat_den score 0.98 margin 0.13 · speaker spk_001 0.85")
    assert live.describe_event(stopped).endswith("REJECT SPEAKER tat_den · speaker spk_001 0.74")
    assert live.describe_event(enrolling).endswith(
        f"REJECT SPEAKER_ENROLLING mo_cua · enrolling spk_001 3/{ENROL_COMMANDS}"
    )
    assert live.describe_event(plain).endswith("REJECT LOW_SCORE")
    names = {"spk_001": "Chủ nhà"}
    assert live.describe_event(passed, names).endswith("· speaker spk_001 Chủ nhà 0.85")
    assert live.describe_event(enrolling, names).endswith(f"· enrolling spk_001 Chủ nhà 3/{ENROL_COMMANDS}")


def test_a_capture_and_its_boxes_read_as_events() -> None:
    capture = {"seq": 1, "kind": "CAPTURE", "boot": 7, "captureSeq": 2, "imageBytes": 90000, "saved": False}
    assert live.describe_event(event(capture)).endswith("CAPTURE B7_000002 90000 bytes, not saved")
    box = {"name": "cup", "scorePermille": 812, "x1": 1, "y1": 2, "x2": 3, "y2": 4}
    found = {"deviceId": DEVICE, "boot": 7, "captureSeq": 2, "width": 640, "height": 360, "detectMs": 1840}
    view = live.View()
    view.update(message("detections", {**found, "boxes": [box]}))
    assert any("DETECT B7_000002: 1 found in 1840 ms: cup 0.81" in line for line in view.render(now_monotonic=0.0))
    assert live.one_line(message("image", b"\xff\xd8")).endswith("image chunk 2 bytes")


def test_the_roster_a_board_keeps_gets_its_own_line() -> None:
    view = live.View()
    people = [
        {"id": "spk_001", "name": "Chủ nhà", "enrolled": True},
        {"id": "spk_003", "name": "Bé Na", "enrolled": False},
    ]
    roster = {"deviceId": DEVICE, "version": 7, "check": True, "speakers": people}
    view.update(message("speakers", roster))
    assert "  speakers v7 check on: spk_001 Chủ nhà (enrolled), spk_003 Bé Na (no voiceprint)" in view.render(
        now_monotonic=0.0
    )
    enrolling = {**roster, "enrollingId": "spk_003", "enrolCount": 4}
    assert live.one_line(message("speakers", enrolling)).endswith(f"; enrolling spk_003 4/{ENROL_COMMANDS}")


def test_each_event_names_its_speaker_from_the_boards_roster() -> None:
    view = live.View()
    people = [{"id": "spk_001", "name": "Chủ nhà", "enrolled": True}]
    view.update(message("speakers", {"deviceId": DEVICE, "version": 7, "check": True, "speakers": people}))
    passed = event(
        {
            "seq": 30,
            "kind": "COMMAND",
            "commandId": "bat_den",
            "scorePermille": 978,
            "marginPermille": 130,
            "speakerId": "spk_001",
            "speakerPermille": 846,
        }
    )
    view.update(passed)
    assert any(line.endswith("· speaker spk_001 Chủ nhà 0.85") for line in view.render(now_monotonic=0.0))
    assert live.one_line(passed, view.names(DEVICE)).endswith("· speaker spk_001 Chủ nhà 0.85")
    assert view.names("sr-unknown") == {}


def test_what_was_kept_shows_on_the_screen() -> None:
    view = live.View()
    view.update(message("image", b"\xff\xd8"))
    view.kept.append("sr-1 image 10 bytes: B7_000002.jpg")
    assert "kept  sr-1 image 10 bytes: B7_000002.jpg" in view.render()


def test_a_late_command_takes_its_place_ahead_of_the_next_sentence() -> None:
    view = live.View()
    view.update(event({"seq": 200, "kind": "REJECT", "code": "LOW_SCORE"}))
    view.update(event({"seq": 150, "kind": "WAKE", "scorePermille": 900}))
    seqs = [m.payload["seq"] for m in view._boards[DEVICE].events]
    assert seqs == [150, 200]


def test_a_board_that_restarted_is_not_sorted_into_its_old_events() -> None:
    view = live.View()
    view.update(event({"seq": 90000, "kind": "WAKE", "scorePermille": 900}))
    view.update(event({"seq": 10, "kind": "WAKE", "scorePermille": 900}))
    seqs = [m.payload["seq"] for m in view._boards[DEVICE].events]
    assert seqs == [90000, 10]


def test_the_kept_lines_are_written_under_the_lock_render_reads_them_by() -> None:
    view = live.View()
    done = threading.Event()
    with view._lock:
        writer = threading.Thread(target=lambda: (view.note_kept(["a picture"]), done.set()))
        writer.start()
        assert not done.wait(0.2)
    writer.join(2)
    assert done.is_set()
    assert list(view.kept) == ["a picture"]


def test_the_header_says_how_long_the_broker_has_not_answered_and_then_what_to_try() -> None:
    assert live.link_text(True, 0.0) == "connected"
    assert live.link_text(False, 3.0) == "connecting for 3 s"
    assert live.link_text(False, 6.0) == "connecting for 6 s - make broker-up?"


def test_a_board_coming_online_gets_the_clock_then_once_a_window() -> None:
    sent: list[tuple[str, str, int]] = []
    clock = live.ClockSender(
        lambda topic, payload, qos: sent.append((topic, payload, qos)), now_ms=lambda: 1796290000123
    )
    clock.on_status(DEVICE, "ONLINE", now_monotonic=100.0)
    assert sent == [(f"sr/{DEVICE}/down/cmd", '{"op": "SET_TIME", "utcMs": 1796290000123}', 1)]
    clock.tick(now_monotonic=100.0 + live.CLOCK_WINDOW_S - 1)
    assert len(sent) == 1
    clock.tick(now_monotonic=100.0 + live.CLOCK_WINDOW_S)
    assert len(sent) == 2


def test_a_board_gone_offline_gets_no_clock() -> None:
    sent: list[tuple[str, str, int]] = []
    clock = live.ClockSender(lambda topic, payload, qos: sent.append((topic, payload, qos)), now_ms=lambda: 1)
    clock.on_status(DEVICE, "ONLINE", now_monotonic=0.0)
    clock.on_status(DEVICE, "OFFLINE", now_monotonic=1.0)
    clock.tick(now_monotonic=10.0 * live.CLOCK_WINDOW_S)
    assert len(sent) == 1


def test_set_time_passes_the_device_command_schema() -> None:
    import jsonschema

    from srhost.generated.payload import SCHEMAS

    jsonschema.validate(json.loads(live.set_time_command(1796290000123)), SCHEMAS["device_cmd"])
    try:
        jsonschema.validate({"op": "SET_TIME"}, SCHEMAS["device_cmd"])
    except jsonschema.ValidationError:
        return
    raise AssertionError("SET_TIME without utcMs passed")
