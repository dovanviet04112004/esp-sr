// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/web_state.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

import { type SamplePlanPayload, samplePlanSchema } from "./sample_plan.js";
import { type SampleResultPayload, sampleResultSchema } from "./sample_result.js";

/** What the board pushes to its page over the WebSocket whenever one part changes and every 5 s (KEHOACH 10.7): which board it is, whether it has a session with the server and a settings password, the work as sample_plan holds it, the take that runs, the last take's fate on the board, the newest results as sample_result holds them, its Wi-Fi with the networks it remembers and the details of the one it holds, the networks it last heard, the claim link it was given, how the last change to the board's people went, its volume with its floor, its firmware version, and on an S31 board its Bluetooth headsets. */
export interface WebStatePayload {
  deviceId: string;
  online: boolean;
  plan?: SamplePlanPayload;
  recording?: {
    takeId: string;
    elapsedMs: number;
    seconds: number;
  };
  done?: {
    takeId: string;
    saved: boolean;
    sent: boolean;
    code?: string;
  };
  results: SampleResultPayload[];
  pinSet: boolean;
  wifi: {
    ssid: string;
    joined: boolean;
    ip?: string;
    rssiDbm?: number;
    ap: boolean;
    apSsid?: string;
    apOffInS?: number;
    scanning: boolean;
    trying?: string;
    failed?: "WRONG_PASSWORD" | "NO_NETWORK" | "TIMEOUT";
    known?: {
      ssid: string;
      secure: boolean;
    }[];
    info?: {
      netmask: string;
      gateway: string;
      dns?: string;
      channel: number;
      bssid: string;
      security: "OPEN" | "WEP" | "WPA" | "WPA2" | "WPA3" | "WPA2_WPA3" | "OTHER";
    };
  };
  networks?: {
    ssid: string;
    rssiDbm: number;
    secure: boolean;
  }[];
  claim?: {
    state: "ASKING" | "OFFERED" | "OWNED" | "FAILED";
    url?: string;
    expiresInS?: number;
  };
  person?: {
    op: "ADD" | "EDIT" | "REMOVE" | "ENROL";
    state: "ASKING" | "ADDED" | "EDITED" | "REMOVED" | "FULL" | "NOT_FOUND" | "NO_OWNER" | "REFUSED" | "FAILED" | "OPENED";
    code?: string;
  };
  settings: {
    volume: number;
    volumeMin: number;
  };
  status: {
    fw: string;
  };
  headset?: {
    searching: boolean;
    devices: {
      address: string;
      name: string;
      paired: boolean;
      connected: boolean;
      /** A link the person asked for is under way (ADR-1006 of esp-sr-s31). */
      connecting: boolean;
      /** The last link the person asked for did not come, until the next try. */
      failed: boolean;
      /** The headset's battery as it reports it, in tens; absent when it reports none. */
      batteryPercent?: number;
    }[];
  };
  /** Voice enrolment on the chip (KEHOACH 10.18): whether the board checks voices, who has a chip voiceprint, and the enrolment running or just over. */
  enrol?: {
    /** The board carries the speaker net, so it enrols and checks voices. */
    checks: boolean;
    /** The board records takes, so the server gets the enrolment's audio (KEHOACH 10.18). */
    records: boolean;
    enrolled: string[];
    code?: string;
    count?: number;
    need?: number;
    state?: "LISTENING" | "DONE" | "ENDED";
  };
}

export const webStateSchema = z.strictObject({
  deviceId: z.string().max(32).regex(new RegExp("^[A-Za-z0-9_-]{4,32}$", "u")),
  online: z.boolean(),
  plan: samplePlanSchema.optional(),
  recording: z.strictObject({
    takeId: z.string().max(36).regex(new RegExp("^[A-Za-z0-9-]{1,36}$", "u")),
    elapsedMs: z.number().int().min(0).max(4294967295),
    seconds: z.number().int().min(1).max(30),
  }).optional(),
  done: z.strictObject({
    takeId: z.string().max(36).regex(new RegExp("^[A-Za-z0-9-]{1,36}$", "u")),
    saved: z.boolean(),
    sent: z.boolean(),
    code: z.string().max(32).regex(new RegExp("^[A-Z0-9_]{1,32}$", "u")).optional(),
  }).optional(),
  results: z.array(sampleResultSchema).max(8),
  pinSet: z.boolean(),
  wifi: z.strictObject({
    ssid: z.string().max(32),
    joined: z.boolean(),
    ip: z.string().max(15).regex(new RegExp("^[0-9.]{7,15}$", "u")).optional(),
    rssiDbm: z.number().int().min(-128).max(0).optional(),
    ap: z.boolean(),
    apSsid: z.string().max(32).regex(new RegExp("^[A-Za-z0-9-]{1,32}$", "u")).optional(),
    apOffInS: z.number().int().min(0).max(3600).optional(),
    scanning: z.boolean(),
    trying: z.string().min(1).max(32).optional(),
    failed: z.enum(["WRONG_PASSWORD", "NO_NETWORK", "TIMEOUT"]).optional(),
    known: z.array(z.strictObject({
      ssid: z.string().min(1).max(32),
      secure: z.boolean(),
    })).max(5).optional(),
    info: z.strictObject({
      netmask: z.string().max(15).regex(new RegExp("^[0-9.]{7,15}$", "u")),
      gateway: z.string().max(15).regex(new RegExp("^[0-9.]{7,15}$", "u")),
      dns: z.string().max(15).regex(new RegExp("^[0-9.]{7,15}$", "u")).optional(),
      channel: z.number().int().min(1).max(14),
      bssid: z.string().max(17).regex(new RegExp("^([0-9a-f]{2}:){5}[0-9a-f]{2}$", "u")),
      security: z.enum(["OPEN", "WEP", "WPA", "WPA2", "WPA3", "WPA2_WPA3", "OTHER"]),
    }).optional(),
  }),
  networks: z.array(z.strictObject({
    ssid: z.string().min(1).max(32),
    rssiDbm: z.number().int().min(-128).max(0),
    secure: z.boolean(),
  })).max(16).optional(),
  claim: z.strictObject({
    state: z.enum(["ASKING", "OFFERED", "OWNED", "FAILED"]),
    url: z.string().min(1).max(255).optional(),
    expiresInS: z.number().int().min(0).max(604800).optional(),
  }).optional(),
  person: z.strictObject({
    op: z.enum(["ADD", "EDIT", "REMOVE", "ENROL"]),
    state: z.enum(["ASKING", "ADDED", "EDITED", "REMOVED", "FULL", "NOT_FOUND", "NO_OWNER", "REFUSED", "FAILED", "OPENED"]),
    code: z.string().max(9).regex(new RegExp("^spk_[0-9]{3,5}$", "u")).optional(),
  }).optional(),
  settings: z.strictObject({
    volume: z.number().int().min(0).max(100),
    volumeMin: z.number().int().min(0).max(100),
  }),
  status: z.strictObject({
    fw: z.string().max(32),
  }),
  headset: z.strictObject({
    searching: z.boolean(),
    devices: z.array(z.strictObject({
      address: z.string().max(17).regex(new RegExp("^([0-9a-f]{2}:){5}[0-9a-f]{2}$", "u")),
      name: z.string().max(32),
      paired: z.boolean(),
      connected: z.boolean(),
      connecting: z.boolean(),
      failed: z.boolean(),
      batteryPercent: z.number().int().min(10).max(100).optional(),
    })).max(8),
  }).optional(),
  enrol: z.strictObject({
    checks: z.boolean(),
    records: z.boolean(),
    enrolled: z.array(z.string().max(9).regex(new RegExp("^spk_[0-9]{3,5}$", "u"))).max(8),
    code: z.string().max(9).regex(new RegExp("^spk_[0-9]{3,5}$", "u")).optional(),
    count: z.number().int().min(0).max(255).optional(),
    need: z.number().int().min(1).max(255).optional(),
    state: z.enum(["LISTENING", "DONE", "ENDED"]).optional(),
  }).optional(),
}) satisfies z.ZodType<WebStatePayload>;
