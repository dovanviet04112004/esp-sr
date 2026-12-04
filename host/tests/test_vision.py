"""vision joins chunks into the picture the board sent and refuses what is not a chunk."""

from __future__ import annotations

import io
import json
import time
import zlib
from pathlib import Path

import pytest
from PIL import Image

from srhost import mqtt_rx, vision
from srhost.generated import vision as contract

DEVICE = "sr-30eda01e4630"
PICTURE = bytes(range(256)) * 3


def chunk(data: bytes, index: int, count: int, total: int = len(PICTURE), **change: int) -> bytes:
    fields = {
        "magic": contract.CHUNK_MAGIC_U32,
        "version": contract.CHUNK_VERSION,
        "index": index,
        "count": count,
        "flags": 0,
        "boot": 7,
        "seq": 2,
        "total_bytes": total,
        "crc32": zlib.crc32(data),
    }
    fields.update(change)
    return contract.CHUNK_HEADER.pack(*(fields[name] for name in contract.CHUNK_HEADER_FIELDS)) + data


def test_chunks_in_any_order_make_the_picture(tmp_path: Path) -> None:
    assembler = vision.Assembler(tmp_path)
    parts = [PICTURE[:300], PICTURE[300:600], PICTURE[600:]]
    assert assembler.take(DEVICE, chunk(parts[2], 2, 3)) is None
    assert assembler.take(DEVICE, chunk(parts[0], 0, 3)) is None
    path = assembler.take(DEVICE, chunk(parts[1], 1, 3))
    assert path == tmp_path / DEVICE / "B7_000002.jpg"
    assert path.read_bytes() == PICTURE


def test_a_chunk_sent_twice_changes_nothing(tmp_path: Path) -> None:
    assembler = vision.Assembler(tmp_path)
    assert assembler.take(DEVICE, chunk(PICTURE[:300], 0, 2)) is None
    assert assembler.take(DEVICE, chunk(PICTURE[:300], 0, 2)) is None
    assert assembler.take(DEVICE, chunk(PICTURE[300:], 1, 2)).read_bytes() == PICTURE


def test_a_picture_missing_a_chunk_never_lands(tmp_path: Path) -> None:
    assembler = vision.Assembler(tmp_path)
    assert assembler.take(DEVICE, chunk(PICTURE[:300], 0, 2)) is None
    assert not list(tmp_path.rglob("*.jpg"))


@pytest.mark.parametrize(
    ("body", "reason"),
    [
        (b"short", "shorter"),
        (chunk(PICTURE, 0, 1, magic=1), "magic"),
        (chunk(PICTURE, 0, 1, version=99), "version"),
        (chunk(PICTURE, 3, 3), "chunk 3 of 3"),
        (chunk(PICTURE, 0, 1, crc32=1), "crc32"),
    ],
)
def test_what_is_not_a_chunk_is_refused(body: bytes, reason: str) -> None:
    with pytest.raises(vision.ChunkError, match=reason):
        vision.parse_chunk(body)


def test_chunks_that_do_not_add_up_are_refused(tmp_path: Path) -> None:
    assembler = vision.Assembler(tmp_path)
    with pytest.raises(vision.ChunkError, match="header says"):
        assembler.take(DEVICE, chunk(PICTURE, 0, 1, total=len(PICTURE) + 1))


def test_an_image_message_keeps_its_bytes_and_stays_out_of_the_log() -> None:
    message = mqtt_rx.parse(f"sr/{DEVICE}/up/image", b"\xff\xd8 not text", rx_utc="now")
    assert (message.kind, message.device, message.body) == ("image", DEVICE, b"\xff\xd8 not text")
    assert not message.rejected
    assert "body" not in json.loads(message.to_json())


def test_a_capture_command_passes_its_own_schema() -> None:
    command = json.loads(vision.capture_command("PHOTO"))
    assert mqtt_rx.schema_error("device_cmd", command) is None


def test_a_capture_command_with_no_such_mode_fails_its_schema() -> None:
    command = json.loads(vision.capture_command("DETECT"))
    assert mqtt_rx.schema_error("device_cmd", command) is not None


def test_boxes_land_beside_their_picture_and_read_as_one_line(tmp_path: Path) -> None:
    payload = {
        "deviceId": DEVICE,
        "boot": 7,
        "captureSeq": 2,
        "width": 640,
        "height": 360,
        "detectMs": 1840,
        "boxes": [{"name": "cup", "scorePermille": 812, "x1": 1, "y1": 2, "x2": 3, "y2": 4}],
    }
    path = vision.Assembler(tmp_path).keep_boxes(DEVICE, payload)
    assert path == tmp_path / DEVICE / "B7_000002.json"
    assert json.loads(path.read_text(encoding="utf-8")) == payload
    assert vision.describe_boxes(payload) == "B7_000002: 1 found in 1840 ms: cup 0.81"
    assert vision.describe_boxes({**payload, "boxes": []}).endswith("nothing")


def test_the_live_feed_serves_the_newest_picture_and_counts_them() -> None:
    feed = vision.LiveFeed()
    now_s = time.monotonic()
    feed.take(b"first", at_s=now_s - 3.5)
    feed.take(b"second one", at_s=now_s - 3.0)
    assert feed.jpeg() == b"second one"
    state = feed.state()
    assert (state["serial"], state["fps"]) == (2, 2.0)
    assert state["ageS"] >= 3.0


def test_a_preview_frame_reaches_the_page_and_no_file(tmp_path: Path) -> None:
    assembler = vision.Assembler(tmp_path)
    feed = vision.LiveFeed()
    body = chunk(PICTURE, 0, 1, flags=contract.CHUNK_FLAG_PREVIEW)
    vision.on_message(assembler, mqtt_rx.parse(f"sr/{DEVICE}/up/image", body, rx_utc="now"), feed)
    assert feed.jpeg() == PICTURE
    assert not list(tmp_path.rglob("*.jpg"))


def test_a_picture_lands_in_a_file_beside_a_live_page(tmp_path: Path) -> None:
    assembler = vision.Assembler(tmp_path)
    feed = vision.LiveFeed()
    vision.on_message(assembler, mqtt_rx.parse(f"sr/{DEVICE}/up/image", chunk(PICTURE, 0, 1), rx_utc="now"), feed)
    assert (tmp_path / DEVICE / "B7_000002.jpg").read_bytes() == PICTURE
    assert feed.state()["serial"] == 0


def sensors_report(has_fix: bool) -> bytes:
    place = {"latE7": 210285000, "lonE7": 1058542000}
    gps = {"hasFix": has_fix, **place, "satellites": 7, "inView": 9, "antennaOpen": False}
    report = {"deviceId": DEVICE, "boot": 7, "uptimeS": 40, "gps": gps, "ir": {"active": False, "hits": 0}}
    return json.dumps(report).encode()


def test_a_picture_taken_on_a_fix_gets_the_place_beside_it(tmp_path: Path) -> None:
    assembler = vision.Assembler(tmp_path)
    vision.on_message(assembler, mqtt_rx.parse(f"sr/{DEVICE}/up/sensors", sensors_report(True), rx_utc="now"))
    vision.on_message(assembler, mqtt_rx.parse(f"sr/{DEVICE}/up/image", chunk(PICTURE, 0, 1), rx_utc="now"))
    place = json.loads((tmp_path / DEVICE / "B7_000002_place.json").read_text(encoding="utf-8"))
    assert place == {"latE7": 210285000, "lonE7": 1058542000}


def test_a_lost_fix_leaves_the_next_picture_without_a_place(tmp_path: Path) -> None:
    assembler = vision.Assembler(tmp_path)
    for has_fix in (True, False):
        report = mqtt_rx.parse(f"sr/{DEVICE}/up/sensors", sensors_report(has_fix), rx_utc="now")
        vision.on_message(assembler, report)
    vision.on_message(assembler, mqtt_rx.parse(f"sr/{DEVICE}/up/image", chunk(PICTURE, 0, 1), rx_utc="now"))
    assert (tmp_path / DEVICE / "B7_000002.jpg").exists()
    assert not (tmp_path / DEVICE / "B7_000002_place.json").exists()


def picture_turned_a_quarter(path: Path, size: tuple[int, int] = (400, 200)) -> None:
    """A black file that viewers show turned a quarter, 200 x 400 by default, as board C's are."""
    image = Image.new("RGB", size)
    exif = image.getexif()
    exif[0x0112] = 6
    image.save(path, exif=exif)


BOXES = {
    "deviceId": DEVICE,
    "boot": 7,
    "captureSeq": 2,
    "width": 100,
    "height": 200,
    "detectMs": 1920,
    "boxes": [{"name": "cup", "scorePermille": 880, "x1": 10, "y1": 20, "x2": 60, "y2": 120}],
}


@pytest.mark.parametrize("boxes_first", [True, False])
def test_the_boxes_land_drawn_on_the_upright_picture_whichever_came_first(tmp_path: Path, boxes_first: bool) -> None:
    assembler = vision.Assembler(tmp_path)
    picture = assembler.folder(DEVICE) / "B7_000002_full.jpg"
    picture.parent.mkdir(parents=True)
    if boxes_first:
        assembler.keep_boxes(DEVICE, BOXES)
        assert assembler.mark(DEVICE, 7, 2) is None
        picture_turned_a_quarter(picture)
    else:
        picture_turned_a_quarter(picture)
        assert assembler.mark(DEVICE, 7, 2) is None
        assembler.keep_boxes(DEVICE, BOXES)
    drawn = assembler.mark(DEVICE, 7, 2)
    assert drawn == assembler.folder(DEVICE) / "B7_000002_full_boxes.jpg"
    with Image.open(drawn) as image:
        assert image.size == (200, 400)
        red, green, _ = image.convert("RGB").getpixel((20 + 1, 150))
    assert red > 150 > green


def test_a_detect_that_found_nothing_still_leaves_its_picture(tmp_path: Path) -> None:
    assembler = vision.Assembler(tmp_path)
    picture = assembler.folder(DEVICE) / "B7_000002_full.jpg"
    picture.parent.mkdir(parents=True)
    picture_turned_a_quarter(picture)
    assembler.keep_boxes(DEVICE, {**BOXES, "boxes": []})
    assert assembler.mark(DEVICE, 7, 2).exists()


def test_the_full_picture_lands_under_its_own_name(tmp_path: Path) -> None:
    assembler = vision.Assembler(tmp_path)
    big = assembler.take(DEVICE, chunk(PICTURE, 0, 1, flags=contract.CHUNK_FLAG_FULL))
    assert big.name == "B7_000002_full.jpg"
    assert big.read_bytes() == PICTURE


def test_the_boxes_land_centred_across_the_full_picture(tmp_path: Path) -> None:
    assembler = vision.Assembler(tmp_path)
    picture = assembler.folder(DEVICE) / "B7_000002_full.jpg"
    picture.parent.mkdir(parents=True)
    picture_turned_a_quarter(picture, (400, 300))
    assembler.keep_boxes(DEVICE, BOXES)
    drawn = assembler.mark(DEVICE, 7, 2)
    assert drawn == assembler.folder(DEVICE) / "B7_000002_full_boxes.jpg"
    with Image.open(drawn) as image:
        upright = image.convert("RGB")
    assert upright.size == (300, 400)
    # Twice as tall as the 100 x 200 frame, and the 200 px it then spans sit 50 px in from each side.
    red, green, _ = upright.getpixel((70 + 1, 150))
    assert red > 150 > green
    assert upright.getpixel((20 + 1, 150))[0] < 100


def test_a_chunk_of_another_count_is_refused_not_a_crash(tmp_path: Path) -> None:
    assembler = vision.Assembler(tmp_path)
    assembler.take(DEVICE, chunk(PICTURE[:10], 0, 3))
    with pytest.raises(vision.ChunkError, match="its picture 3"):
        assembler.take(DEVICE, chunk(PICTURE[10:20], 1, 2))


def test_chunks_that_never_finish_are_forgotten(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    assembler = vision.Assembler(tmp_path)
    assembler.take(DEVICE, chunk(PICTURE[:10], 0, 2))
    later = time.monotonic() + vision.PARTS_KEPT_S + 1
    monkeypatch.setattr(vision.time, "monotonic", lambda: later)
    assembler.take(DEVICE, chunk(PICTURE[:10], 0, 2, seq=3))
    assert list(assembler._open) == [(DEVICE, "image", 7, 3, 0)]


def test_a_name_handed_out_again_keeps_the_older_files(tmp_path: Path) -> None:
    assembler = vision.Assembler(tmp_path)
    first = assembler.take(DEVICE, chunk(PICTURE, 0, 1))
    first.with_suffix(".json").write_text("{}", encoding="utf-8")
    again = PICTURE[::-1]
    path = assembler.take(DEVICE, chunk(again, 0, 1, total=len(again)))
    assert path.read_bytes() == again
    assert not path.with_suffix(".json").exists()
    assert (tmp_path / DEVICE / "B7_000002_old1.jpg").read_bytes() == PICTURE
    assert (tmp_path / DEVICE / "B7_000002_old1.json").exists()


def test_the_same_chunks_delivered_twice_move_nothing(tmp_path: Path) -> None:
    assembler = vision.Assembler(tmp_path)
    assembler.take(DEVICE, chunk(PICTURE, 0, 1))
    assembler.take(DEVICE, chunk(PICTURE, 0, 1))
    assert [p.name for p in (tmp_path / DEVICE).iterdir()] == ["B7_000002.jpg"]


def test_boxes_with_crossed_corners_still_draw(tmp_path: Path) -> None:
    picture = tmp_path / "p.jpg"
    Image.new("RGB", (40, 80)).save(picture)
    box = {"name": "cup", "scorePermille": 500, "x1": 30, "y1": 60, "x2": 10, "y2": 20}
    vision.draw_boxes(picture, {"width": 40, "height": 80, "boxes": [box]}, tmp_path / "out.jpg")
    assert (tmp_path / "out.jpg").exists()


def jpeg_chunk(flags: int = 0) -> bytes:
    """One chunk carrying a real JPEG, so boxes can be drawn on it."""
    buffer = io.BytesIO()
    Image.new("RGB", (400, 200), "white").save(buffer, "JPEG")
    return chunk(buffer.getvalue(), 0, 1, total=len(buffer.getvalue()), flags=flags)


def up(kind: str, payload: dict | bytes, device: str = DEVICE) -> mqtt_rx.Message:
    body = payload if isinstance(payload, bytes) else json.dumps({"deviceId": device, **payload}).encode()
    return mqtt_rx.parse(f"sr/{device}/up/{kind}", body, rx_utc="now")


DETECTIONS = {k: v for k, v in BOXES.items() if k != "deviceId"}


def test_a_photo_waits_for_the_picture_and_its_boxes_in_any_order(tmp_path: Path) -> None:
    for first in ("image", "detections"):
        shot = vision.OneShot(vision.Assembler(tmp_path / first), "PHOTO", DEVICE)
        messages = {
            "image": up("image", jpeg_chunk(contract.CHUNK_FLAG_FULL)),
            "detections": up("detections", DETECTIONS),
        }
        shot.handle(messages[first])
        assert not shot.done.is_set()
        assert shot.missing() == ("detections" if first == "image" else "full image")
        shot.handle(messages["detections" if first == "image" else "image"])
        assert shot.done.is_set()
        assert shot.problem is None
        assert (tmp_path / first / DEVICE / "B7_000002_full_boxes.jpg").exists()


def test_boxes_that_fail_to_draw_still_count_as_come(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    shot = vision.OneShot(vision.Assembler(tmp_path), "PHOTO", DEVICE)
    shot.handle(up("image", jpeg_chunk(contract.CHUNK_FLAG_FULL)))

    def broken(*_args: object) -> None:
        raise OSError("image file is truncated")

    monkeypatch.setattr(vision, "draw_boxes", broken)
    with pytest.raises(OSError):
        shot.handle(up("detections", DETECTIONS))
    assert shot.missing() == "nothing"


def test_a_whole_write_leaves_no_part_behind(tmp_path: Path) -> None:
    path = tmp_path / "B7_000002.jpg"
    vision.write_whole(path, PICTURE)
    vision.write_whole(path, PICTURE[::-1])
    assert path.read_bytes() == PICTURE[::-1]
    assert [p.name for p in tmp_path.iterdir()] == ["B7_000002.jpg"]


RX_UTC = "2026-11-11T12:00:10.000+00:00"
CAPTURE = {
    "deviceId": DEVICE,
    "boot": 7,
    "captureSeq": 2,
    "mode": "JOURNAL",
    "uptimeMs": 40000,
    "sentBoot": 7,
    "sentUptimeMs": 46000,
    "late": False,
    "imageBytes": len(PICTURE),
    "sent": True,
    "saved": True,
    "noteMs": 4200,
    "noteBytes": len(PICTURE),
    "noteDropped": 0,
    "noteSaved": True,
}


def record(rx_utc: str = RX_UTC, **change: object) -> mqtt_rx.Message:
    payload = {"capture": {**CAPTURE, **change}, "sensors": json.loads(sensors_report(True))}
    return mqtt_rx.parse(f"sr/{DEVICE}/up/record", json.dumps(payload).encode(), rx_utc=rx_utc)


def acking(tmp_path: Path) -> tuple[vision.Assembler, list[tuple[str, int, int]]]:
    acks: list[tuple[str, int, int]] = []
    return vision.Assembler(tmp_path, lambda device, boot, seq: acks.append((device, boot, seq))), acks


def test_a_note_lands_as_a_wave_beside_the_picture_of_the_same_seq(tmp_path: Path) -> None:
    assembler = vision.Assembler(tmp_path)
    vision.keep(assembler, up("image", chunk(PICTURE[:300], 0, 2)))
    lines = vision.keep(assembler, up("note", chunk(PICTURE, 0, 1)))
    assert lines == [f"{DEVICE} note {len(PICTURE)} bytes: {tmp_path / DEVICE / 'B7_000002.wav'}"]
    assert (tmp_path / DEVICE / "B7_000002.wav").read_bytes() == PICTURE
    assert not (tmp_path / DEVICE / "B7_000002.jpg").exists()


def test_a_record_with_all_its_parts_is_kept_and_acked(tmp_path: Path) -> None:
    assembler, acks = acking(tmp_path)
    vision.keep(assembler, up("note", chunk(PICTURE, 0, 1)))
    vision.keep(assembler, up("image", chunk(PICTURE, 0, 1, flags=contract.CHUNK_FLAG_FULL)))
    lines = vision.keep(assembler, record())
    entry = json.loads((tmp_path / DEVICE / "B7_000002_record.json").read_text(encoding="utf-8"))
    assert entry["capture"]["noteMs"] == 4200
    assert entry["sensors"]["gps"]["hasFix"] is True
    assert entry["files"] == ["B7_000002_full.jpg", "B7_000002.wav"]
    assert entry["capturedUtc"] == "2026-11-11T12:00:04.000+00:00"
    assert entry["capturedFrom"] == "received"
    assert acks == [(DEVICE, 7, 2)]
    assert lines == [
        f"{DEVICE} record B7_000002 JOURNAL: picture {len(PICTURE)} bytes, note {len(PICTURE)} bytes, acked: "
        f"{tmp_path / DEVICE / 'B7_000002_record.json'}"
    ]


def test_a_record_after_its_boxes_draws_nothing_again(tmp_path: Path) -> None:
    assembler = vision.Assembler(tmp_path)
    vision.keep(assembler, up("image", jpeg_chunk(contract.CHUNK_FLAG_FULL)))
    vision.keep(assembler, up("detections", DETECTIONS))
    drawn = (tmp_path / DEVICE / "B7_000002_full_boxes.jpg").stat().st_mtime_ns
    payload = {"capture": {**CAPTURE, "noteBytes": 0}, "detections": BOXES}
    message = mqtt_rx.parse(f"sr/{DEVICE}/up/record", json.dumps(payload).encode(), rx_utc=RX_UTC)
    lines = vision.keep(assembler, message)
    assert not any("boxes drawn" in line for line in lines)
    assert (tmp_path / DEVICE / "B7_000002_full_boxes.jpg").stat().st_mtime_ns == drawn


def test_a_record_before_its_picture_is_acked_once_the_picture_lands(tmp_path: Path) -> None:
    assembler, acks = acking(tmp_path)
    vision.keep(assembler, up("note", chunk(PICTURE, 0, 1)))
    vision.keep(assembler, record())
    assert acks == []
    vision.keep(assembler, up("image", chunk(PICTURE, 0, 1, flags=contract.CHUNK_FLAG_FULL)))
    vision.keep(assembler, up("image", chunk(PICTURE, 0, 1, flags=contract.CHUNK_FLAG_FULL)))
    assert acks == [(DEVICE, 7, 2)]
    entry = json.loads((tmp_path / DEVICE / "B7_000002_record.json").read_text(encoding="utf-8"))
    assert entry["files"] == ["B7_000002_full.jpg", "B7_000002.wav"]


def test_a_picture_of_another_size_than_the_record_says_is_not_acked(tmp_path: Path) -> None:
    assembler, acks = acking(tmp_path)
    vision.keep(assembler, up("image", chunk(PICTURE, 0, 1, flags=contract.CHUNK_FLAG_FULL)))
    vision.keep(assembler, record(imageBytes=len(PICTURE) + 1, noteBytes=0))
    assert acks == []


def test_a_record_sent_again_is_acked_again(tmp_path: Path) -> None:
    assembler, acks = acking(tmp_path)
    for message in (record(imageBytes=0, noteBytes=0), record(imageBytes=0, noteBytes=0, late=True)):
        vision.keep(assembler, message)
    assert acks == [(DEVICE, 7, 2), (DEVICE, 7, 2)]


def test_a_record_with_the_board_clock_takes_its_time_from_it(tmp_path: Path) -> None:
    assembler = vision.Assembler(tmp_path)
    vision.keep(assembler, record(sentBoot=8, imageBytes=0, noteBytes=0, utcMs=1794554866250))
    entry = json.loads((tmp_path / DEVICE / "B7_000002_record.json").read_text(encoding="utf-8"))
    assert entry["capturedUtc"] == "2026-11-13T07:27:46.250+00:00"
    assert entry["capturedFrom"] == "board"


def test_a_record_from_an_earlier_run_has_no_capture_time(tmp_path: Path) -> None:
    assembler = vision.Assembler(tmp_path)
    vision.keep(assembler, record(sentBoot=8, imageBytes=0, noteBytes=0))
    entry = json.loads((tmp_path / DEVICE / "B7_000002_record.json").read_text(encoding="utf-8"))
    assert entry["capturedUtc"] is None
    assert entry["capturedFrom"] == "unknown"


def test_a_late_record_draws_its_boxes_on_the_full_picture(tmp_path: Path) -> None:
    assembler = vision.Assembler(tmp_path)
    vision.keep(assembler, up("image", jpeg_chunk(contract.CHUNK_FLAG_FULL | contract.CHUNK_FLAG_LATE)))
    payload = {"capture": {**CAPTURE, "late": True, "noteBytes": 0}, "detections": BOXES}
    message = mqtt_rx.parse(f"sr/{DEVICE}/up/record", json.dumps(payload).encode(), rx_utc=RX_UTC)
    lines = vision.keep(assembler, message)
    assert (tmp_path / DEVICE / "B7_000002.json").exists()
    assert (tmp_path / DEVICE / "B7_000002_full_boxes.jpg").exists()
    assert any(line.endswith("B7_000002_full_boxes.jpg") for line in lines)


def test_a_record_naming_another_device_is_refused() -> None:
    payload = {"capture": {**CAPTURE, "deviceId": "sr-other01"}}
    message = mqtt_rx.parse(f"sr/{DEVICE}/up/record", json.dumps(payload).encode(), rx_utc=RX_UTC)
    assert message.rejected and "sr-other01" in (message.error or "")


def test_a_journal_waits_for_both_pictures_the_boxes_the_note_and_the_record(tmp_path: Path) -> None:
    shot = vision.OneShot(vision.Assembler(tmp_path), "JOURNAL", DEVICE)
    assert shot.wait_s() == vision.ONCE_WAIT_S + contract.NOTE_MAX_S
    for message in (up("detections", DETECTIONS), up("image", jpeg_chunk(contract.CHUNK_FLAG_FULL))):
        shot.handle(message)
    assert shot.missing() == "note and record"
    shot.handle(up("note", chunk(PICTURE, 0, 1)))
    shot.handle(record())
    assert shot.done.is_set()


def test_a_detect_knows_when_its_record_came_so_it_can_ack_it(tmp_path: Path) -> None:
    shot = vision.OneShot(vision.Assembler(tmp_path), "PHOTO", DEVICE)
    shot.handle(record(late=True, imageBytes=0, noteBytes=0))
    assert not shot.recorded.is_set()
    shot.handle(record(imageBytes=0, noteBytes=0))
    assert shot.recorded.is_set()


def test_what_the_card_sends_again_is_not_the_capture_asked_for(tmp_path: Path) -> None:
    shot = vision.OneShot(vision.Assembler(tmp_path), "JOURNAL", DEVICE)
    shot.handle(up("image", jpeg_chunk(contract.CHUNK_FLAG_FULL | contract.CHUNK_FLAG_LATE)))
    shot.handle(up("note", chunk(PICTURE, 0, 1, flags=contract.CHUNK_FLAG_LATE)))
    shot.handle(record(late=True))
    assert shot.missing() == "detections and full image and note and record"


def test_a_photo_needs_its_full_picture_and_boxes(tmp_path: Path) -> None:
    shot = vision.OneShot(vision.Assembler(tmp_path), "PHOTO", DEVICE)
    shot.handle(up("image", jpeg_chunk()))
    assert not shot.done.is_set()
    shot.handle(up("image", jpeg_chunk(contract.CHUNK_FLAG_FULL)))
    assert shot.missing() == "detections"
    shot.handle(up("detections", DETECTIONS))
    assert shot.done.is_set()


def test_a_chunk_that_is_refused_is_not_a_picture(tmp_path: Path) -> None:
    shot = vision.OneShot(vision.Assembler(tmp_path), "PHOTO", DEVICE)
    shot.handle(up("image", chunk(PICTURE, 0, 1, crc32=1, flags=contract.CHUNK_FLAG_FULL)))
    assert not shot.done.is_set()
    assert shot.missing() == "detections and full image"


def test_a_refusal_ends_the_wait_with_its_code(tmp_path: Path) -> None:
    shot = vision.OneShot(vision.Assembler(tmp_path), "PHOTO", DEVICE)
    shot.handle(up("event", {"seq": 0, "kind": "ERROR", "code": "VISION_BUSY"}))
    assert shot.done.is_set()
    assert shot.problem == "the board answered ERROR VISION_BUSY"


def test_what_another_board_sends_is_not_this_ones_capture(tmp_path: Path) -> None:
    shot = vision.OneShot(vision.Assembler(tmp_path), "PHOTO", DEVICE)
    shot.handle(up("image", jpeg_chunk(), device="sr-other01"))
    assert not shot.done.is_set()
    assert not list(tmp_path.rglob("*.jpg"))


def test_the_boards_online_are_those_whose_last_status_says_so(tmp_path: Path) -> None:
    shot = vision.OneShot(vision.Assembler(tmp_path), "PHOTO", None)
    for device, state in (("sr-aaaa01", "ONLINE"), ("sr-bbbb01", "ONLINE"), ("sr-aaaa01", "OFFLINE")):
        shot.handle(up("status", {"state": state, "fw": "0.1.0"}, device=device))
    assert vision.sole_board(shot.online) == "sr-bbbb01"


@pytest.mark.parametrize("online", [set(), {"sr-aaaa01", "sr-bbbb01"}])
def test_no_board_or_several_ask_for_a_device(online: set[str]) -> None:
    with pytest.raises(ValueError, match="pass DEVICE="):
        vision.sole_board(online)
