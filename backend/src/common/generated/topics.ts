// GENERATED FILE - DO NOT EDIT.
// Source: contracts/mqtt_topics.yaml
// Regenerate: python3 tools/gen_contracts.py

import type { ZodType } from "zod";

import { ackSchema } from "./ack.js";
import { activitySetSchema } from "./activity_set.js";
import { boardTicketSchema } from "./board_ticket.js";
import { claimAskSchema } from "./claim_ask.js";
import { claimOfferSchema } from "./claim_offer.js";
import { clipAskSchema } from "./clip_ask.js";
import { commandSetSchema } from "./command_set.js";
import { detectionsSchema } from "./detections.js";
import { deviceCmdSchema } from "./device_cmd.js";
import { enrolTextSchema } from "./enrol_text.js";
import { eventSchema } from "./event.js";
import { hardwareSchema } from "./hardware.js";
import { heartbeatSchema } from "./heartbeat.js";
import { otaManifestSchema } from "./ota_manifest.js";
import { recordSchema } from "./record.js";
import { recorderAnswerSchema } from "./recorder_answer.js";
import { recorderAskSchema } from "./recorder_ask.js";
import { samplePlanSchema } from "./sample_plan.js";
import { sampleResultSchema } from "./sample_result.js";
import { sensorsSchema } from "./sensors.js";
import { speakerRosterSchema } from "./speaker_roster.js";
import { speakerSetSchema } from "./speaker_set.js";
import { statusSchema } from "./status.js";
import { telemetrySchema } from "./telemetry.js";
import { wifiStateSchema } from "./wifi_state.js";

export const DEVICE_ID_MAX = 32;
export const HEARTBEAT_INTERVAL_S = 30;
export const TELEMETRY_PERIOD_MS = 1000;
export const TELEMETRY_SAMPLES = 10;

export type TopicId =
  | "status"
  | "hardware"
  | "heartbeat"
  | "telemetry"
  | "event"
  | "cmd"
  | "commands"
  | "speakers"
  | "roster"
  | "image"
  | "detections"
  | "sensors"
  | "note"
  | "record"
  | "ack"
  | "ota"
  | "claim_ask"
  | "claim_offer"
  | "ticket"
  | "recorder_ask"
  | "recorder_answer"
  | "sample_plan"
  | "sample_result"
  | "wifi"
  | "file"
  | "activities"
  | "clip_ask"
  | "clip"
  | "enrol";

export interface Topic {
  readonly id: TopicId;
  readonly path: string;
  readonly direction: "up" | "down";
  readonly qos: 0 | 1 | 2;
  readonly retain: boolean;
  readonly will: boolean;
  /** The validator of the payload; null for a stream of binary chunks (vision.ts). */
  readonly schema: ZodType | null;
}

export const TOPICS = {
  status: { id: "status", path: "sr/{deviceId}/up/status", direction: "up", qos: 1, retain: true, will: true, schema: statusSchema },
  hardware: { id: "hardware", path: "sr/{deviceId}/up/hardware", direction: "up", qos: 1, retain: true, will: false, schema: hardwareSchema },
  heartbeat: { id: "heartbeat", path: "sr/{deviceId}/up/heartbeat", direction: "up", qos: 0, retain: false, will: false, schema: heartbeatSchema },
  telemetry: { id: "telemetry", path: "sr/{deviceId}/up/telemetry", direction: "up", qos: 0, retain: false, will: false, schema: telemetrySchema },
  event: { id: "event", path: "sr/{deviceId}/up/event", direction: "up", qos: 1, retain: false, will: false, schema: eventSchema },
  cmd: { id: "cmd", path: "sr/{deviceId}/down/cmd", direction: "down", qos: 1, retain: false, will: false, schema: deviceCmdSchema },
  commands: { id: "commands", path: "sr/{deviceId}/down/commands", direction: "down", qos: 1, retain: true, will: false, schema: commandSetSchema },
  speakers: { id: "speakers", path: "sr/{deviceId}/down/speakers", direction: "down", qos: 1, retain: true, will: false, schema: speakerSetSchema },
  roster: { id: "roster", path: "sr/{deviceId}/up/speakers", direction: "up", qos: 1, retain: true, will: false, schema: speakerRosterSchema },
  image: { id: "image", path: "sr/{deviceId}/up/image", direction: "up", qos: 1, retain: false, will: false, schema: null },
  detections: { id: "detections", path: "sr/{deviceId}/up/detections", direction: "up", qos: 1, retain: false, will: false, schema: detectionsSchema },
  sensors: { id: "sensors", path: "sr/{deviceId}/up/sensors", direction: "up", qos: 0, retain: false, will: false, schema: sensorsSchema },
  note: { id: "note", path: "sr/{deviceId}/up/note", direction: "up", qos: 1, retain: false, will: false, schema: null },
  record: { id: "record", path: "sr/{deviceId}/up/record", direction: "up", qos: 1, retain: false, will: false, schema: recordSchema },
  ack: { id: "ack", path: "sr/{deviceId}/down/ack", direction: "down", qos: 1, retain: false, will: false, schema: ackSchema },
  ota: { id: "ota", path: "sr/{deviceId}/down/ota", direction: "down", qos: 1, retain: false, will: false, schema: otaManifestSchema },
  claim_ask: { id: "claim_ask", path: "sr/{deviceId}/up/claim", direction: "up", qos: 1, retain: false, will: false, schema: claimAskSchema },
  claim_offer: { id: "claim_offer", path: "sr/{deviceId}/down/claim", direction: "down", qos: 1, retain: false, will: false, schema: claimOfferSchema },
  ticket: { id: "ticket", path: "sr/{deviceId}/down/ticket", direction: "down", qos: 1, retain: false, will: false, schema: boardTicketSchema },
  recorder_ask: { id: "recorder_ask", path: "sr/{deviceId}/up/recorder", direction: "up", qos: 1, retain: false, will: false, schema: recorderAskSchema },
  recorder_answer: { id: "recorder_answer", path: "sr/{deviceId}/down/recorder", direction: "down", qos: 1, retain: false, will: false, schema: recorderAnswerSchema },
  sample_plan: { id: "sample_plan", path: "sr/{deviceId}/down/sample_plan", direction: "down", qos: 1, retain: true, will: false, schema: samplePlanSchema },
  sample_result: { id: "sample_result", path: "sr/{deviceId}/down/sample_result", direction: "down", qos: 1, retain: false, will: false, schema: sampleResultSchema },
  wifi: { id: "wifi", path: "sr/{deviceId}/up/wifi", direction: "up", qos: 1, retain: true, will: false, schema: wifiStateSchema },
  file: { id: "file", path: "sr/{deviceId}/up/file", direction: "up", qos: 1, retain: false, will: false, schema: null },
  activities: { id: "activities", path: "sr/{deviceId}/down/activities", direction: "down", qos: 1, retain: true, will: false, schema: activitySetSchema },
  clip_ask: { id: "clip_ask", path: "sr/{deviceId}/up/clip_ask", direction: "up", qos: 1, retain: false, will: false, schema: clipAskSchema },
  clip: { id: "clip", path: "sr/{deviceId}/down/clip", direction: "down", qos: 1, retain: false, will: false, schema: null },
  enrol: { id: "enrol", path: "sr/{deviceId}/down/enrol", direction: "down", qos: 1, retain: true, will: false, schema: enrolTextSchema },
} as const satisfies { readonly [K in TopicId]: Topic };

/** The path of a topic for one board. */
export function buildTopic(id: TopicId, deviceId: string): string {
  return TOPICS[id].path.replace("{deviceId}", deviceId);
}

/** The subscription filter of a topic for every board. */
export function topicFilter(id: TopicId): string {
  return TOPICS[id].path.replace("{deviceId}", "+");
}

/** Which topic a received path is, and of which board; null when it is none. */
export function matchTopic(path: string): { topic: Topic; deviceId: string } | null {
  for (const topic of Object.values(TOPICS) as Topic[]) {
    const [prefix = "", suffix = ""] = topic.path.split("{deviceId}");
    if (path.startsWith(prefix) && path.endsWith(suffix) && path.length > prefix.length + suffix.length) {
      return { topic, deviceId: path.slice(prefix.length, path.length - suffix.length) };
    }
  }
  return null;
}
