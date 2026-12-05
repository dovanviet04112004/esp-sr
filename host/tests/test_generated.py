"""srhost.generated agrees with contracts/ and with what a real board sends (KEHOACH 4.2, 7.7)."""

from __future__ import annotations

import copy
import typing

import jsonschema
import pytest

from srhost import mqtt_rx
from srhost.generated import payload, stream, topics

# Sent by board B on 26/09 over sr-emqx; only the device id identifies it.
BOARD_HEARTBEAT = {
    "deviceId": "sr-3485188f7a70",
    "fw": "0.1.0",
    "uptimeS": 38,
    "heapInternalFree": 93799,
    "heapInternalMin": 88075,
    "heapPsramFree": 8317652,
    "heapPsramMin": 8317232,
    "dmaOverflows": 0,
    "framesDropped": 0,
    "cleanDropped": 0,
    "eventsDropped": 0,
    "jsonArenaPeak": 1800,
    "rssiDbm": -27,
}


def validator(name: str) -> jsonschema.Draft202012Validator:
    schema = payload.SCHEMAS[name]
    jsonschema.Draft202012Validator.check_schema(schema)
    return mqtt_rx.VALIDATORS[name]


def test_every_topic_has_its_schema() -> None:
    assert {t.schema for t in topics.TOPICS} - {"binary"} <= set(payload.SCHEMAS)


@pytest.mark.parametrize("name", sorted(payload.SCHEMAS))
def test_every_schema_is_valid_draft_2020_12(name: str) -> None:
    validator(name)


@pytest.mark.parametrize("name", sorted(payload.SCHEMAS))
def test_typed_dicts_carry_exactly_the_schema_fields(name: str) -> None:
    cls = getattr(payload, "".join(part.capitalize() for part in name.split("_")))
    assert set(typing.get_type_hints(cls)) == set(payload.SCHEMAS[name]["properties"])


def test_a_heartbeat_from_board_b_validates() -> None:
    validator("heartbeat").validate(BOARD_HEARTBEAT)


@pytest.mark.parametrize(
    ("field", "value"),
    [("framesDropped", -1), ("deviceId", "no spaces allowed"), ("smuggled", 1)],
)
def test_a_tampered_heartbeat_is_refused(field: str, value: object) -> None:
    tampered = copy.deepcopy(BOARD_HEARTBEAT)
    tampered[field] = value
    with pytest.raises(jsonschema.ValidationError):
        validator("heartbeat").validate(tampered)


def test_telemetry_accepts_the_level_of_digital_silence() -> None:
    sample = {"doaDeg": -1, "doaConf": 0, "vad": False, "levelDbfs": -128, "gainDb": 0}
    validator("telemetry").validate({"deviceId": "sr-3485188f7a70", "seq": 0, "state": "LISTEN", "samples": [sample]})


DETECTIONS = {
    "deviceId": "sr-30eda01e4630",
    "boot": 7,
    "captureSeq": 2,
    "width": 640,
    "height": 360,
    "detectMs": 1840,
    "boxes": [{"name": "cell phone", "scorePermille": 812, "x1": 10, "y1": 20, "x2": 110, "y2": 220}],
}


def test_a_detection_from_board_c_validates() -> None:
    validator("detections").validate(DETECTIONS)


@pytest.mark.parametrize(
    ("change", "reason"),
    [({"boot": -1}, "minimum"), ({"boxes": [{"name": "x"}]}, "required"), ({"smuggled": 1}, "additional")],
)
def test_a_tampered_detection_is_refused(change: dict, reason: str) -> None:
    with pytest.raises(jsonschema.ValidationError, match=reason if reason != "minimum" else "less than"):
        validator("detections").validate({**DETECTIONS, **change})


def test_a_record_carries_its_parts_by_their_own_schemas() -> None:
    capture = {
        "deviceId": "sr-30eda01e4630",
        "boot": 7,
        "captureSeq": 2,
        "mode": "DETECT",
        "uptimeMs": 1,
        "sentBoot": 7,
        "sentUptimeMs": 2,
        "late": False,
        "imageBytes": 9,
        "sent": True,
        "saved": True,
        "noteMs": 0,
        "noteBytes": 0,
        "noteDropped": 0,
        "noteSaved": False,
    }
    validator("record").validate({"capture": capture, "detections": DETECTIONS})
    with pytest.raises(jsonschema.ValidationError, match="less than"):
        validator("record").validate({"capture": capture, "detections": {**DETECTIONS, "boot": -1}})
    with pytest.raises(jsonschema.ValidationError, match="capture"):
        validator("record").validate({"detections": DETECTIONS})


def test_a_capture_event_must_say_what_it_kept() -> None:
    event = {"deviceId": "sr-30eda01e4630", "seq": 1, "kind": "CAPTURE", "boot": 7, "captureSeq": 2, "imageBytes": 9}
    with pytest.raises(jsonschema.ValidationError, match="saved"):
        validator("event").validate(event)
    validator("event").validate({**event, "saved": True})


def test_a_capture_command_must_name_its_mode() -> None:
    with pytest.raises(jsonschema.ValidationError, match="captureMode"):
        validator("device_cmd").validate({"op": "CAPTURE"})
    validator("device_cmd").validate({"op": "CAPTURE", "captureMode": "PHOTO"})
    with pytest.raises(jsonschema.ValidationError, match="captureMode"):
        validator("device_cmd").validate({"op": "CAPTURE", "captureMode": "DETECT"})


def test_a_record_action_of_the_boards_page_must_name_its_take() -> None:
    take = "0b6f2c1e-4a7d-4c9b-9e3f-2d1a5b7c8e90"
    validator("web_action").validate({"op": "RECORD", "takeId": take})
    validator("web_action").validate({"op": "STOP"})
    with pytest.raises(jsonschema.ValidationError, match="takeId"):
        validator("web_action").validate({"op": "RECORD"})
    with pytest.raises(jsonschema.ValidationError, match="RECORD_SAMPLE"):
        validator("device_cmd").validate({"op": "RECORD_SAMPLE"})


def test_a_wifi_order_from_afar_names_its_network_and_the_board_reports_how_it_ended() -> None:
    validator("device_cmd").validate({"op": "WIFI_SCAN"})
    validator("device_cmd").validate({"op": "WIFI_JOIN", "ssid": "Nhà Ba", "password": "mat khau 8"})
    validator("device_cmd").validate({"op": "WIFI_FORGET", "ssid": "Nhà Ba"})
    with pytest.raises(jsonschema.ValidationError, match="ssid"):
        validator("device_cmd").validate({"op": "WIFI_JOIN", "password": "mat khau 8"})
    with pytest.raises(jsonschema.ValidationError, match="does not match"):
        validator("device_cmd").validate({"op": "WIFI_JOIN", "ssid": "Nhà Ba", "password": "mật khẩu"})
    state = {
        "deviceId": "sr-30eda01e4630",
        "joined": True,
        "ssid": "Nhà Ba",
        "ip": "192.168.1.23",
        "rssiDbm": -52,
        "known": [{"ssid": "Nhà Ba", "secure": True}],
        "networks": [{"ssid": "Quán", "rssiDbm": -70, "secure": False}],
        "scanning": False,
        "last": {"op": "JOIN", "ssid": "Nhà Mới", "result": "NO_SERVER"},
    }
    validator("wifi_state").validate(state)
    with pytest.raises(jsonschema.ValidationError, match="SOMETIMES"):
        validator("wifi_state").validate({**state, "last": {**state["last"], "result": "SOMETIMES"}})


def test_a_join_or_a_setting_of_the_boards_page_must_say_what_it_sets() -> None:
    token = "0123456789abcdef0123456789abcdef"
    validator("web_action").validate({"op": "JOIN", "ssid": "Nhà Ba", "password": "mat khau 8", "token": token})
    validator("web_action").validate({"op": "SET", "key": "VOLUME", "value": 60, "token": token})
    with pytest.raises(jsonschema.ValidationError, match="WAKE_TH"):
        validator("web_action").validate({"op": "SET", "key": "WAKE_TH", "value": 820, "token": token})
    validator("web_action").validate({"op": "CLAIM"})
    with pytest.raises(jsonschema.ValidationError, match="ssid"):
        validator("web_action").validate({"op": "JOIN", "password": "mat khau 8"})
    with pytest.raises(jsonschema.ValidationError, match="value"):
        validator("web_action").validate({"op": "SET", "key": "VOLUME"})
    with pytest.raises(jsonschema.ValidationError, match="does not match"):
        validator("web_action").validate({"op": "JOIN", "ssid": "Nhà Ba", "password": "mật khẩu"})
    with pytest.raises(jsonschema.ValidationError, match="does not match"):
        validator("web_action").validate({"op": "SET", "key": "VOLUME", "value": 50, "token": "not-a-token"})


def test_a_forget_or_a_headset_op_of_the_boards_page_must_name_its_target() -> None:
    validator("web_action").validate({"op": "FORGET", "ssid": "Nhà Ba"})
    validator("web_action").validate({"op": "BT_SEARCH"})
    validator("web_action").validate({"op": "BT_PAIR", "address": "a4:c1:38:0b:2e:7f"})
    with pytest.raises(jsonschema.ValidationError, match="ssid"):
        validator("web_action").validate({"op": "FORGET"})
    with pytest.raises(jsonschema.ValidationError, match="address"):
        validator("web_action").validate({"op": "BT_FORGET"})
    with pytest.raises(jsonschema.ValidationError, match="does not match"):
        validator("web_action").validate({"op": "BT_PAIR", "address": "A4-C1-38-0B-2E-7F"})


def test_topics_build_and_match_back() -> None:
    for t in topics.TOPICS:
        path = t.build("sr-3485188f7a70")
        assert topics.match(path) == (t, "sr-3485188f7a70")
    assert topics.match("sr//up/status") is None


def test_the_stream_header_packs_to_its_declared_size() -> None:
    assert stream.HEADER.size == stream.HEADER_BYTES
    assert int.from_bytes(stream.MAGIC, "little") == stream.MAGIC_U32
    assert len(stream.HEADER_FIELDS) == len(stream.HEADER.unpack(bytes(stream.HEADER_BYTES)))
