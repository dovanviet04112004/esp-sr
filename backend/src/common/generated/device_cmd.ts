// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/device_cmd.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** One instruction from the host to a board. SET_TIME carries the host's clock at sending, Unix ms (KEHOACH 3.19). WIFI_SCAN, WIFI_JOIN and WIFI_FORGET set the board's Wi-Fi from afar (KEHOACH 10.6); WIFI_JOIN's password, printable ASCII, empty for an open network or one it remembers, crosses the server once and is never kept. NAV_LOG records the raw IMU and GPS stream to the card for navLogS seconds, 0 stops it (KEHOACH 3.20). START_ACTIVITY begins a guided journal entry as its phrase does (KEHOACH 3.22). */
export interface DeviceCmdPayload {
  op: "SET_CONFIG" | "SET_STREAM" | "SPEAK" | "CALIBRATE" | "REBOOT" | "SPEAKER_ENROL" | "SPEAKER_ENROL_CANCEL" | "CAPTURE" | "SET_TIME" | "WIFI_SCAN" | "WIFI_JOIN" | "WIFI_FORGET" | "NAV_LOG" | "START_ACTIVITY";
  requestId?: string;
  key?: string;
  value?: number;
  stream?: {
    mode: number;
    host?: string;
    port?: number;
    durationS?: number;
  };
  text?: string;
  speakerId?: string;
  captureMode?: "PHOTO" | "PREVIEW" | "JOURNAL";
  utcMs?: number;
  ssid?: string;
  password?: string;
  navLogS?: number;
  activityId?: string;
}

export const deviceCmdSchema = z.strictObject({
  op: z.enum(["SET_CONFIG", "SET_STREAM", "SPEAK", "CALIBRATE", "REBOOT", "SPEAKER_ENROL", "SPEAKER_ENROL_CANCEL", "CAPTURE", "SET_TIME", "WIFI_SCAN", "WIFI_JOIN", "WIFI_FORGET", "NAV_LOG", "START_ACTIVITY"]),
  requestId: z.string().max(16).regex(new RegExp("^[A-Za-z0-9_-]{1,16}$", "u")).optional(),
  key: z.string().max(31).regex(new RegExp("^[a-z0-9_]{1,15}/[a-z0-9_]{1,15}$", "u")).optional(),
  value: z.number().int().min(-2147483648).max(2147483647).optional(),
  stream: z.strictObject({
    mode: z.number().int().min(0).max(4),
    host: z.string().max(64).regex(new RegExp("^[A-Za-z0-9.-]{1,64}$", "u")).optional(),
    port: z.number().int().min(1).max(65535).optional(),
    durationS: z.number().int().min(1).max(3600).optional(),
  }).optional(),
  text: z.string().min(1).max(128).optional(),
  speakerId: z.string().max(9).regex(new RegExp("^spk_[0-9]{3,5}$", "u")).optional(),
  captureMode: z.enum(["PHOTO", "PREVIEW", "JOURNAL"]).optional(),
  utcMs: z.number().int().min(0).max(9007199254740991).optional(),
  ssid: z.string().min(1).max(32).optional(),
  password: z.string().max(64).regex(new RegExp("^[ -~]{0,64}$", "u")).optional(),
  navLogS: z.number().int().min(0).max(7200).optional(),
  activityId: z.string().max(32).regex(new RegExp("^[a-z0-9_]{1,32}$", "u")).optional(),
})
  .superRefine((value, ctx) => {
    if (value.op === "SET_CONFIG") {
      for (const name of ["key", "value"] as const) {
        if (value[name] === undefined) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when op is SET_CONFIG` });
        }
      }
    }
    if (value.op === "SET_STREAM") {
      for (const name of ["stream"] as const) {
        if (value[name] === undefined) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when op is SET_STREAM` });
        }
      }
    }
    if (value.op === "SPEAK") {
      for (const name of ["text"] as const) {
        if (value[name] === undefined) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when op is SPEAK` });
        }
      }
    }
    if (value.op === "SPEAKER_ENROL") {
      for (const name of ["speakerId"] as const) {
        if (value[name] === undefined) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when op is SPEAKER_ENROL` });
        }
      }
    }
    if (value.op === "CAPTURE") {
      for (const name of ["captureMode"] as const) {
        if (value[name] === undefined) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when op is CAPTURE` });
        }
      }
    }
    if (value.op === "SET_TIME") {
      for (const name of ["utcMs"] as const) {
        if (value[name] === undefined) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when op is SET_TIME` });
        }
      }
    }
    if (value.op === "WIFI_JOIN") {
      for (const name of ["ssid"] as const) {
        if (value[name] === undefined) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when op is WIFI_JOIN` });
        }
      }
    }
    if (value.op === "WIFI_FORGET") {
      for (const name of ["ssid"] as const) {
        if (value[name] === undefined) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when op is WIFI_FORGET` });
        }
      }
    }
    if (value.op === "NAV_LOG") {
      for (const name of ["navLogS"] as const) {
        if (value[name] === undefined) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when op is NAV_LOG` });
        }
      }
    }
    if (value.op === "START_ACTIVITY") {
      for (const name of ["activityId"] as const) {
        if (value[name] === undefined) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when op is START_ACTIVITY` });
        }
      }
    }
  }) satisfies z.ZodType<DeviceCmdPayload>;
