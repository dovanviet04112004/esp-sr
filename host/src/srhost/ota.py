"""Update one board over Wi-Fi through its recovery app (KEHOACH 7.6, ADR-0050): stage the image for the HTTP server
that make ota runs in a container, send down/ota, then follow up/status until the board runs its product again.

Status goes OFFLINE, ONLINE with fw recovery-<version> while the recovery app fetches, then ONLINE with the
product's fw; staying in the recovery app means a fetch or a check failed, and its UART log says which.
Run: uv run python -m srhost.ota --device <deviceId> --bin <file> --stage <dir> [--kind FIRMWARE|MODELS]"""

from __future__ import annotations

import argparse
import hashlib
import json
import struct
import sys
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path

import paho.mqtt.client as mqtt

from srhost.config import ConfigError, MqttConfig, OtaConfig, mqtt_config, ota_config
from srhost.generated import topics
from srhost.generated.payload import SCHEMAS
from srhost.mqtt_rx import KEEPALIVE_S, Message, parse, schema_error

BROKER_WAIT_S = 5.0
FOLLOW_S = 600.0
RECOVERY_PREFIX = "recovery-"
IMAGE_MAGIC = 0xE9
APP_DESC_MAGIC = 0xABCD5432
APP_DESC_AT = 0x20  # image header 24 B + first segment header 8 B
APP_DESC_VERSION_AT = 16
APP_DESC_VERSION_BYTES = 32
KINDS = tuple(SCHEMAS["ota_manifest"]["properties"]["kind"]["enum"])


class ImageError(ValueError):
    """The file is not an image this tool sends; the message says why."""


def app_version(blob: bytes) -> str:
    """The version an ESP-IDF app image carries in its esp_app_desc_t."""
    head = APP_DESC_AT + APP_DESC_VERSION_AT + APP_DESC_VERSION_BYTES
    if len(blob) < head or blob[0] != IMAGE_MAGIC:
        raise ImageError("not an ESP-IDF app image")
    (magic,) = struct.unpack_from("<I", blob, APP_DESC_AT)
    if magic != APP_DESC_MAGIC:
        raise ImageError("an app image without esp_app_desc_t")
    raw = blob[APP_DESC_AT + APP_DESC_VERSION_AT : head]
    return raw.split(b"\0", 1)[0].decode("ascii", errors="replace")


def manifest_of(blob: bytes, kind: str, version: str, url: str) -> dict:
    """The ota_manifest of blob at url, checked against its schema."""
    manifest = {
        "kind": kind,
        "version": version,
        "url": url,
        "sha256": hashlib.sha256(blob).hexdigest(),
        "sizeBytes": len(blob),
    }
    error = schema_error("ota_manifest", manifest)
    if error:
        raise ImageError(error)
    return manifest


def staged(blob: bytes, name: str, stage: Path) -> str:
    """The path under stage where blob now sits, named by its sha256 so a newer image never takes an older's URL."""
    relative = f"{hashlib.sha256(blob).hexdigest()[:16]}/{Path(name).name}"
    target = stage / relative
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(blob)
    return relative


@dataclass
class Progress:
    """What the board's status said since the request went out."""

    offline: bool = False
    staying_fw: str | None = None
    recovery_fw: str | None = None
    product_fw: str | None = None
    product_result: str | None = None
    seen: list[str] = field(default_factory=list)

    def take(self, message: Message) -> None:
        if message.kind != "status" or message.payload is None:
            return
        state, fw = message.payload["state"], message.payload.get("fw", "")
        self.seen.append(f"{state} {fw}".strip())
        if state == "OFFLINE":
            self.offline = True
        elif fw.startswith(RECOVERY_PREFIX):
            self.recovery_fw = fw
        elif self.recovery_fw is not None:
            self.product_fw = fw
            self.product_result = message.payload.get("lastOtaResult")
        else:
            self.staying_fw = fw

    @property
    def done(self) -> bool:
        return self.product_fw is not None

    @property
    def succeeded(self) -> bool:
        """The product came back and says the recovery app took the image whole, as status lastOtaResult."""
        return self.done and self.product_result == "OK"


def report(device: str, manifest: dict, progress: Progress, waited_s: float) -> list[str]:
    """One line on where the update stands."""
    what = f"{manifest['kind']} {manifest['version']} ({manifest['sizeBytes']} B)"
    if progress.succeeded:
        return [f"{device} runs {progress.product_fw} again after taking {what} through {progress.recovery_fw}"]
    if progress.done and progress.product_result is None:
        return [f"{device} runs {progress.product_fw} again, but its status has no lastOtaResult to say {what} went in"]
    if progress.done:
        return [f"{device} came back to {progress.product_fw} without {what}: {progress.product_result}"]
    if progress.recovery_fw is not None:
        return [f"{device} is still in {progress.recovery_fw} after {waited_s:.0f} s: the fetch or a check failed"]
    if progress.offline:
        return [f"{device} restarted but its recovery app never came online within {waited_s:.0f} s"]
    if progress.staying_fw is not None:
        return [f"{device} stays on {progress.staying_fw}: it did not act on down/ota; is APP_OTA_ENABLE built in?"]
    return [f"no status from {device} within {waited_s:.0f} s: is the deviceId right and the board online?"]


def send(cfg: MqttConfig, device: str, manifest: dict, follow_s: float) -> tuple[Progress, float]:
    """Publish manifest on the board's down/ota, then follow its status until the product is back or follow_s ends."""
    progress = Progress()
    subscribed = threading.Event()
    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2)
    client.username_pw_set(cfg.user, cfg.password)
    status = topics.BY_ID["status"]

    def connected(c: mqtt.Client, _userdata, _flags, reason, _properties) -> None:
        if not reason.is_failure:
            c.subscribe([(status.build(device), status.qos)])

    client.on_connect = connected
    client.on_subscribe = lambda *_: subscribed.set()
    client.on_message = lambda _c, _u, msg: progress.take(parse(msg.topic, msg.payload))
    client.connect(cfg.host, cfg.port, KEEPALIVE_S)
    client.loop_start()
    started = time.monotonic()
    try:
        if not subscribed.wait(BROKER_WAIT_S):
            raise ConnectionError(f"broker {cfg.host}:{cfg.port} did not take the subscription of {cfg.user}")
        time.sleep(1.0)
        progress.seen.clear()
        spec = topics.BY_ID["ota"]
        sent = client.publish(spec.build(device), json.dumps(manifest).encode(), qos=spec.qos, retain=spec.retain)
        sent.wait_for_publish(BROKER_WAIT_S)
        if not sent.is_published():
            raise ConnectionError(f"broker {cfg.host}:{cfg.port} did not acknowledge down/ota")
        started = time.monotonic()
        while not progress.done and time.monotonic() - started < follow_s:
            time.sleep(0.5)
    finally:
        client.disconnect()
        client.loop_stop()
    return progress, time.monotonic() - started


def url_of(cfg: OtaConfig, relative: str) -> str:
    return f"http://{cfg.host}:{cfg.port}/{relative}"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--device", required=True, help="deviceId of the board, as its boot log prints it")
    parser.add_argument("--bin", required=True, type=Path, help="the app image, or the models image for MODELS")
    parser.add_argument("--stage", required=True, type=Path, help="the folder make ota's HTTP server serves")
    parser.add_argument("--kind", choices=KINDS, default="FIRMWARE")
    parser.add_argument("--version", help="the version to announce; an app image's own by default")
    parser.add_argument("--follow-s", type=float, default=FOLLOW_S)
    args = parser.parse_args(argv)
    try:
        blob = args.bin.read_bytes()
        version = args.version or (
            app_version(blob) if args.kind == "FIRMWARE" else f"models-{hashlib.sha256(blob).hexdigest()[:12]}"
        )
        if args.stage.exists() and not args.stage.is_dir():
            raise ImageError(f"{args.stage} is not a folder")
        manifest = manifest_of(blob, args.kind, version, url_of(ota_config(), staged(blob, args.bin.name, args.stage)))
        progress, waited_s = send(mqtt_config(), args.device, manifest, args.follow_s)
    except (ConfigError, ImageError, OSError) as err:
        print(f"ota: {err}", file=sys.stderr)
        return 1
    for line in report(args.device, manifest, progress, waited_s):
        print(line)
    return 0 if progress.succeeded else 1


if __name__ == "__main__":
    sys.exit(main())
