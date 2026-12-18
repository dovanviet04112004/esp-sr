// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/web_action.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** What the board's page asks over its WebSocket (KEHOACH 10.7): record one slot of the work or stop the take that runs; add, edit or remove one of the board's people; open a person's voice enrolment with the server (ENROL), start or cancel its part on the chip (ENROL_START, ENROL_CANCEL); scan for Wi-Fi, join a network or forget a remembered one; ask for the claim link; change one setting; and on an S31 board search for, link, unlink or forget a Bluetooth headset. Once the board has a settings password, every op but RECORD and STOP carries the token of web_session. */
export interface WebActionPayload {
  op: "RECORD" | "STOP" | "PERSON_ADD" | "PERSON_EDIT" | "PERSON_REMOVE" | "SCAN" | "JOIN" | "FORGET" | "CLAIM" | "SET" | "BT_SEARCH" | "BT_PAIR" | "BT_DISCONNECT" | "BT_FORGET" | "ENROL" | "ENROL_START" | "ENROL_CANCEL";
  takeId?: string;
  token?: string;
  ssid?: string;
  password?: string;
  key?: "VOLUME";
  value?: number;
  address?: string;
  code?: string;
  name?: string;
  gender?: "MALE" | "FEMALE";
  region?: "BAC" | "TRUNG" | "NAM";
  birthYear?: number;
  consent?: boolean;
}

export const webActionSchema = z.strictObject({
  op: z.enum(["RECORD", "STOP", "PERSON_ADD", "PERSON_EDIT", "PERSON_REMOVE", "SCAN", "JOIN", "FORGET", "CLAIM", "SET", "BT_SEARCH", "BT_PAIR", "BT_DISCONNECT", "BT_FORGET", "ENROL", "ENROL_START", "ENROL_CANCEL"]),
  takeId: z.string().max(36).regex(new RegExp("^[A-Za-z0-9-]{1,36}$", "u")).optional(),
  token: z.string().max(32).regex(new RegExp("^[0-9a-f]{32}$", "u")).optional(),
  ssid: z.string().min(1).max(32).optional(),
  password: z.string().max(64).regex(new RegExp("^[ -~]{0,64}$", "u")).optional(),
  key: z.enum(["VOLUME"]).optional(),
  value: z.number().int().min(0).max(100).optional(),
  address: z.string().max(17).regex(new RegExp("^([0-9a-f]{2}:){5}[0-9a-f]{2}$", "u")).optional(),
  code: z.string().max(9).regex(new RegExp("^spk_[0-9]{3,5}$", "u")).optional(),
  name: z.string().min(1).max(32).optional(),
  gender: z.enum(["MALE", "FEMALE"]).optional(),
  region: z.enum(["BAC", "TRUNG", "NAM"]).optional(),
  birthYear: z.number().int().min(1900).max(2100).optional(),
  consent: z.boolean().optional(),
})
  .superRefine((value, ctx) => {
    if (value.op === "RECORD") {
      for (const name of ["takeId"] as const) {
        if (value[name] === undefined) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when op is RECORD` });
        }
      }
    }
    if (value.op === "PERSON_ADD") {
      for (const name of ["name", "gender", "region", "consent"] as const) {
        if (value[name] === undefined) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when op is PERSON_ADD` });
        }
      }
    }
    if (value.op === "PERSON_EDIT") {
      for (const name of ["code", "name", "gender", "region"] as const) {
        if (value[name] === undefined) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when op is PERSON_EDIT` });
        }
      }
    }
    if (value.op === "PERSON_REMOVE") {
      for (const name of ["code"] as const) {
        if (value[name] === undefined) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when op is PERSON_REMOVE` });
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
    if (value.op === "BT_DISCONNECT") {
      for (const name of ["address"] as const) {
        if (value[name] === undefined) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when op is BT_DISCONNECT` });
        }
      }
    }
    if (value.op === "ENROL") {
      for (const name of ["code"] as const) {
        if (value[name] === undefined) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when op is ENROL` });
        }
      }
    }
    if (value.op === "ENROL_START") {
      for (const name of ["code"] as const) {
        if (value[name] === undefined) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when op is ENROL_START` });
        }
      }
    }
  }) satisfies z.ZodType<WebActionPayload>;
