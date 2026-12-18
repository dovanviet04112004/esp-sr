# GENERATED FILE - DO NOT EDIT.
# Source: contracts/mqtt_topics.yaml
# Regenerate: python3 tools/gen_contracts.py

from dataclasses import dataclass

DEVICE_ID_MAX = 32
HEARTBEAT_INTERVAL_S = 30
TELEMETRY_PERIOD_MS = 1000
TELEMETRY_SAMPLES = 10


@dataclass(frozen=True)
class Topic:
    id: str
    path: str
    direction: str
    qos: int
    retain: bool
    schema: str
    will: bool

    def build(self, device_id: str) -> str:
        return self.path.replace("{deviceId}", device_id)


TOPICS = (
    Topic("status", "sr/{deviceId}/up/status", "up", 1, True, "status", True),
    Topic("hardware", "sr/{deviceId}/up/hardware", "up", 1, True, "hardware", False),
    Topic("heartbeat", "sr/{deviceId}/up/heartbeat", "up", 0, False, "heartbeat", False),
    Topic("telemetry", "sr/{deviceId}/up/telemetry", "up", 0, False, "telemetry", False),
    Topic("event", "sr/{deviceId}/up/event", "up", 1, False, "event", False),
    Topic("cmd", "sr/{deviceId}/down/cmd", "down", 1, False, "device_cmd", False),
    Topic("commands", "sr/{deviceId}/down/commands", "down", 1, True, "command_set", False),
    Topic("speakers", "sr/{deviceId}/down/speakers", "down", 1, True, "speaker_set", False),
    Topic("roster", "sr/{deviceId}/up/speakers", "up", 1, True, "speaker_roster", False),
    Topic("image", "sr/{deviceId}/up/image", "up", 1, False, "binary", False),
    Topic("detections", "sr/{deviceId}/up/detections", "up", 1, False, "detections", False),
    Topic("sensors", "sr/{deviceId}/up/sensors", "up", 0, False, "sensors", False),
    Topic("note", "sr/{deviceId}/up/note", "up", 1, False, "binary", False),
    Topic("record", "sr/{deviceId}/up/record", "up", 1, False, "record", False),
    Topic("ack", "sr/{deviceId}/down/ack", "down", 1, False, "ack", False),
    Topic("ota", "sr/{deviceId}/down/ota", "down", 1, False, "ota_manifest", False),
    Topic("claim_ask", "sr/{deviceId}/up/claim", "up", 1, False, "claim_ask", False),
    Topic("claim_offer", "sr/{deviceId}/down/claim", "down", 1, False, "claim_offer", False),
    Topic("ticket", "sr/{deviceId}/down/ticket", "down", 1, False, "board_ticket", False),
    Topic("recorder_ask", "sr/{deviceId}/up/recorder", "up", 1, False, "recorder_ask", False),
    Topic("recorder_answer", "sr/{deviceId}/down/recorder", "down", 1, False, "recorder_answer", False),
    Topic("sample_plan", "sr/{deviceId}/down/sample_plan", "down", 1, True, "sample_plan", False),
    Topic("sample_result", "sr/{deviceId}/down/sample_result", "down", 1, False, "sample_result", False),
    Topic("wifi", "sr/{deviceId}/up/wifi", "up", 1, True, "wifi_state", False),
    Topic("file", "sr/{deviceId}/up/file", "up", 1, False, "binary", False),
    Topic("activities", "sr/{deviceId}/down/activities", "down", 1, True, "activity_set", False),
    Topic("clip_ask", "sr/{deviceId}/up/clip_ask", "up", 1, False, "clip_ask", False),
    Topic("clip", "sr/{deviceId}/down/clip", "down", 1, False, "binary", False),
    Topic("enrol", "sr/{deviceId}/down/enrol", "down", 1, True, "enrol_text", False),
)
BY_ID = {t.id: t for t in TOPICS}


def match(topic: str) -> tuple[Topic, str] | None:
    for t in TOPICS:
        prefix, suffix = t.path.split("{deviceId}")
        if topic.startswith(prefix) and topic.endswith(suffix) and len(topic) > len(prefix) + len(suffix):
            return t, topic[len(prefix) : len(topic) - len(suffix)]
    return None
