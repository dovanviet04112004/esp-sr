// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/web_action.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** What the board's page asks over its WebSocket (KEHOACH 10.7): record one slot of the work or stop the take that runs; scan for Wi-Fi, join a network or forget a remembered one; ask for the claim link; change one setting; and on an S31 board search for, pair or forget a Bluetooth headset. Once the board has a settings password, every op but RECORD and STOP carries the token of web_session. */
export interface WebActionPayload {
  op: "RECORD" | "STOP" | "SCAN" | "JOIN" | "FORGET" | "CLAIM" | "SET" | "BT_SEARCH" | "BT_PAIR" | "BT_FORGET";
  takeId?: string;
  token?: string;
  ssid?: string;
  password?: string;
  key?: "WAKE_TH" | "VOLUME";
  value?: number;
  address?: string;
}

export const webActionSchema = z.strictObject({
  op: z.enum(["RECORD", "STOP", "SCAN", "JOIN", "FORGET", "CLAIM", "SET", "BT_SEARCH", "BT_PAIR", "BT_FORGET"]),
  takeId: z.string().max(36).regex(new RegExp("^[A-Za-z0-9-]{1,36}$", "u")).optional(),
  token: z.string().max(32).regex(new RegExp("^[0-9a-f]{32}$", "u")).optional(),
  ssid: z.string().min(1).max(32).optional(),
  password: z.string().max(64).regex(new RegExp("^[ -~]{0,64}$", "u")).optional(),
  key: z.enum(["WAKE_TH", "VOLUME"]).optional(),
  value: z.number().int().min(0).max(1000).optional(),
  address: z.string().max(17).regex(new RegExp("^([0-9a-f]{2}:){5}[0-9a-f]{2}$", "u")).optional(),
})
  .superRefine((value, ctx) => {
    if (value.op === "RECORD") {
      for (const name of ["takeId"] as const) {
        if (value[name] === undefined) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when op is RECORD` });
        }
      }
    }
    if (value.op === "JOIN") {
      for (const name of ["ssid"] as const) {
        if (value[name] === undefined) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when op is JOIN` });
        }
      }
    }
    if (value.op === "FORGET") {
      for (const name of ["ssid"] as const) {
        if (value[name] === undefined) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when op is FORGET` });
        }
      }
    }
    if (value.op === "SET") {
      for (const name of ["key", "value"] as const) {
        if (value[name] === undefined) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when op is SET` });
        }
      }
    }
    if (value.op === "BT_PAIR") {
      for (const name of ["address"] as const) {
        if (value[name] === undefined) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when op is BT_PAIR` });
        }
      }
    }
    if (value.op === "BT_FORGET") {
      for (const name of ["address"] as const) {
        if (value[name] === undefined) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when op is BT_FORGET` });
        }
      }
    }
  }) satisfies z.ZodType<WebActionPayload>;
