"""ota reads an app image's version, sends only manifests inside ota_manifest.schema.json, stages each image under its
own sha256, and reads the update's progress from the board's status."""

from __future__ import annotations

import hashlib
import json
import struct
from pathlib import Path

import pytest

from srhost import mqtt_rx, ota
from srhost.config import OtaConfig
from test_mqtt_rx import DEVICE


def app_image(version: str, body: bytes = b"\x00" * 64) -> bytes:
    head = bytearray(ota.APP_DESC_AT + 256)
    head[0] = ota.IMAGE_MAGIC
    struct.pack_into("<I", head, ota.APP_DESC_AT, ota.APP_DESC_MAGIC)
    raw = version.encode()
    head[ota.APP_DESC_AT + ota.APP_DESC_VERSION_AT : ota.APP_DESC_AT + ota.APP_DESC_VERSION_AT + len(raw)] = raw
    return bytes(head) + body


def status(state: str, fw: str | None = None, result: str | None = None) -> mqtt_rx.Message:
    payload = {"deviceId": DEVICE, "state": state} | ({"fw": fw} if fw else {})
    payload |= {"lastOtaResult": result} if result else {}
    return mqtt_rx.parse(f"sr/{DEVICE}/up/status", json.dumps(payload).encode())


def test_an_app_image_gives_its_own_version() -> None:
    assert ota.app_version(app_image("0.2.0")) == "0.2.0"


@pytest.mark.parametrize("blob", [b"", b"\x00" * 200, app_image("0.2.0")[:40]])
def test_negative_control_a_file_that_is_no_app_image_is_refused(blob: bytes) -> None:
    with pytest.raises(ota.ImageError):
        ota.app_version(blob)


def test_the_manifest_carries_the_image_sha256_and_size_and_passes_its_schema(tmp_path: Path) -> None:
    blob = app_image("0.2.0")
    url = ota.url_of(OtaConfig("192.168.40.104", 8070), ota.staged(blob, "esp_sr.bin", tmp_path))
    manifest = ota.manifest_of(blob, "FIRMWARE", "0.2.0", url)
    assert manifest["sha256"] == hashlib.sha256(blob).hexdigest() and manifest["sizeBytes"] == len(blob)
    assert url.startswith("http://192.168.40.104:8070/") and url.endswith("/esp_sr.bin")
    assert (tmp_path / url.split(":8070/")[1]).read_bytes() == blob


def test_two_images_of_one_name_never_share_a_url(tmp_path: Path) -> None:
    first, second = (ota.staged(app_image(v), "esp_sr.bin", tmp_path) for v in ("0.2.0", "0.3.0"))
    assert first != second


def test_negative_control_a_manifest_outside_the_schema_is_refused() -> None:
    with pytest.raises(ota.ImageError, match="ota_manifest schema"):
        ota.manifest_of(b"x", "FIRMWARE", "0.2.0", "http://h/" + "a" * 300)
    with pytest.raises(ota.ImageError, match="ota_manifest schema"):
        ota.manifest_of(b"x", "FIRMWARE", "a version with spaces", "http://h/x.bin")


def test_the_update_is_done_once_the_product_comes_back_after_the_recovery_app() -> None:
    progress = ota.Progress()
    for message in (status("OFFLINE"), status("ONLINE", "recovery-0.1.0"), status("OFFLINE")):
        progress.take(message)
    assert not progress.done and progress.recovery_fw == "recovery-0.1.0"
    progress.take(status("ONLINE", "0.2.0", "OK"))
    assert progress.succeeded and progress.product_fw == "0.2.0"


def test_negative_control_the_product_back_with_a_failed_result_is_no_update() -> None:
    progress = ota.Progress()
    for message in (status("ONLINE", "recovery-0.1.0"), status("ONLINE", "0.1.0", "FETCH_FAILED")):
        progress.take(message)
    manifest = {"kind": "MODELS", "version": "models-1", "sizeBytes": 10}
    assert progress.done and not progress.succeeded
    assert "without MODELS models-1 (10 B): FETCH_FAILED" in ota.report(DEVICE, manifest, progress, 60.0)[0]
    progress.product_result = None
    assert "no lastOtaResult" in ota.report(DEVICE, manifest, progress, 60.0)[0]


def test_negative_control_the_product_online_before_any_recovery_app_is_not_the_update() -> None:
    progress = ota.Progress()
    progress.take(status("ONLINE", "0.1.0"))
    assert not progress.done
    manifest = {"kind": "FIRMWARE", "version": "0.2.0", "sizeBytes": 10}
    assert "stays on 0.1.0" in ota.report(DEVICE, manifest, progress, 600.0)[0]


def test_the_report_says_where_an_unfinished_update_stopped() -> None:
    manifest = {"kind": "FIRMWARE", "version": "0.2.0", "sizeBytes": 10}
    stuck = ota.Progress(recovery_fw="recovery-0.1.0")
    assert "still in recovery-0.1.0" in ota.report(DEVICE, manifest, stuck, 600.0)[0]
    assert "no status" in ota.report(DEVICE, manifest, ota.Progress(), 600.0)[0]
