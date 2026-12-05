// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/web_state.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

import { type SamplePlanPayload, samplePlanSchema } from "./sample_plan.js";
import { type SampleResultPayload, sampleResultSchema } from "./sample_result.js";

/** What the board pushes to its page over the WebSocket whenever one part changes and every 5 s (KEHOACH 10.7): which board it is, whether it has a session with the server and a settings password, the work as sample_plan holds it, the take that runs, the last take's fate on the board, the newest results as sample_result holds them, its Wi-Fi with the networks it remembers and the details of the one it holds, the networks it last heard, the claim link it was given, its settings with their bounds, its status, and on an S31 board its Bluetooth headsets. */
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
  settings: {
    wakeTh: number;
    wakeSeed: number;
    wakeMin: number;
    wakeMax: number;
    volume: number;
    volumeMin: number;
  };
  status: {
    fw: string;
    models?: string;
    vision?: string;
    uptimeS: number;
    internalFreeBytes: number;
    internalLargestBytes: number;
    psramFreeBytes: number;
  };
  headset?: {
    searching: boolean;
    devices: {
      address: string;
      name: string;
      paired: boolean;
      connected: boolean;
    }[];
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
  settings: z.strictObject({
    wakeTh: z.number().int().min(0).max(1000),
    wakeSeed: z.number().int().min(0).max(1000),
    wakeMin: z.number().int().min(0).max(1000),
    wakeMax: z.number().int().min(0).max(1000),
    volume: z.number().int().min(0).max(100),
    volumeMin: z.number().int().min(0).max(100),
  }),
  status: z.strictObject({
    fw: z.string().max(32),
    models: z.string().max(32).optional(),
    vision: z.string().max(32).optional(),
    uptimeS: z.number().int().min(0).max(4294967295),
    internalFreeBytes: z.number().int().min(0).max(4294967295),
    internalLargestBytes: z.number().int().min(0).max(4294967295),
    psramFreeBytes: z.number().int().min(0).max(4294967295),
  }),
  headset: z.strictObject({
    searching: z.boolean(),
    devices: z.array(z.strictObject({
      address: z.string().max(17).regex(new RegExp("^([0-9a-f]{2}:){5}[0-9a-f]{2}$", "u")),
      name: z.string().max(32),
      paired: z.boolean(),
      connected: z.boolean(),
    })).max(8),
  }).optional(),
}) satisfies z.ZodType<WebStatePayload>;
