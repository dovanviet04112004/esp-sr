// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/web_action.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** What the board's page asks over its WebSocket (KEHOACH 10.7): record one slot of the work or stop the take that runs, scan for Wi-Fi, join a network, ask for the claim link, or change one setting. Once the board has a settings password, every op but RECORD and STOP carries the token of web_session. */
export interface WebActionPayload {
  op: "RECORD" | "STOP" | "SCAN" | "JOIN" | "CLAIM" | "SET";
  takeId?: string;
  token?: string;
  ssid?: string;
  password?: string;
  key?: "WAKE_TH" | "VOLUME";
  value?: number;
}

export const webActionSchema = z.strictObject({
  op: z.enum(["RECORD", "STOP", "SCAN", "JOIN", "CLAIM", "SET"]),
  takeId: z.string().max(36).regex(new RegExp("^[A-Za-z0-9-]{1,36}$", "u")).optional(),
  token: z.string().max(32).regex(new RegExp("^[0-9a-f]{32}$", "u")).optional(),
  ssid: z.string().min(1).max(32).optional(),
  password: z.string().max(64).regex(new RegExp("^[ -~]{0,64}$", "u")).optional(),
  key: z.enum(["WAKE_TH", "VOLUME"]).optional(),
  value: z.number().int().min(0).max(1000).optional(),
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
    if (value.op === "SET") {
      for (const name of ["key", "value"] as const) {
        if (value[name] === undefined) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when op is SET` });
        }
      }
    }
  }) satisfies z.ZodType<WebActionPayload>;
