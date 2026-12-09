"""nav sends NAV_LOG inside the device_cmd schema and says whether the board was there to take it."""

from __future__ import annotations

import json

import pytest

from srhost import mqtt_rx, nav
from srhost.settings import Answer
from test_mqtt_rx import DEVICE


def test_the_body_is_compact_inside_the_schema() -> None:
    raw = nav.body(1800)
    assert raw == b'{"op":"NAV_LOG","navLogS":1800}'
    assert mqtt_rx.schema_error("device_cmd", json.loads(raw)) is None


def test_negative_control_a_log_past_the_ceiling_is_off_the_schema() -> None:
    assert mqtt_rx.schema_error("device_cmd", json.loads(nav.body(7201))) is not None


@pytest.mark.parametrize(
    ("online", "minutes", "code", "words"),
    [
        (None, 30, 1, "no status"),
        (False, 30, 1, "offline"),
        (True, 30, 0, "logs raw for 30 min"),
        (True, 0, 0, "stops"),
    ],
)
def test_the_report_says_what_the_board_got(online: bool | None, minutes: int, code: int, words: str) -> None:
    line, got = nav.report(DEVICE, minutes, Answer(online=online))
    assert got == code
    assert words in line


def test_minutes_outside_the_ceiling_are_refused_before_anything_is_sent() -> None:
    with pytest.raises(SystemExit):
        nav.main(["--device", DEVICE, "--minutes", "121"])
    with pytest.raises(SystemExit):
        nav.main(["--device", "not a device", "--minutes", "5"])
