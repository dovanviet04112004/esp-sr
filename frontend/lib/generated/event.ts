// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/event.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** Something the board did: a wake word, a command, a rejection, an error code, a capture, or a setting kept: CONFIG names the NVS key it wrote as NAMESPACE_KEY in code (WEB_PIN for web/pin), never its value. */
export interface EventPayload {
  deviceId: string;
  seq: number;
  kind: "WAKE" | "COMMAND" | "REJECT" | "ERROR" | "CAPTURE" | "CONFIG";
  scorePermille?: number;
  marginPermille?: number;
  commandId?: string;
  code?: string;
  doaDeg?: number;
  speakerPermille?: number;
  speakerId?: string;
  enrolCount?: number;
  boot?: number;
  captureSeq?: number;
  imageBytes?: number;
  saved?: boolean;
  ts?: number;
}

export const eventSchema = z.strictObject({
  deviceId: z.string().max(32).regex(new RegExp("^[A-Za-z0-9_-]{4,32}$", "u")),
  seq: z.number().int().min(0).max(4294967295),
  kind: z.enum(["WAKE", "COMMAND", "REJECT", "ERROR", "CAPTURE", "CONFIG"]),
  scorePermille: z.number().int().min(0).max(1000).optional(),
  marginPermille: z.number().int().min(0).max(1000).optional(),
  commandId: z.string().max(32).regex(new RegExp("^[a-z0-9_]{1,32}$", "u")).optional(),
  code: z.string().max(32).regex(new RegExp("^[A-Z0-9_]{1,32}$", "u")).optional(),
  doaDeg: z.number().int().min(-1).max(180).optional(),
  speakerPermille: z.number().int().min(-1000).max(1000).optional(),
  speakerId: z.string().max(9).regex(new RegExp("^spk_[0-9]{3,5}$", "u")).optional(),
  enrolCount: z.number().int().min(1).max(255).optional(),
  boot: z.number().int().min(0).max(4294967295).optional(),
  captureSeq: z.number().int().min(0).max(4294967295).optional(),
  imageBytes: z.number().int().min(0).max(4294967295).optional(),
  saved: z.boolean().optional(),
  ts: z.number().int().min(0).max(4294967295).optional(),
})
  .superRefine((value, ctx) => {
    if (value.kind === "WAKE") {
      for (const name of ["scorePermille"] as const) {
        if (value[name] === undefined) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when kind is WAKE` });
        }
      }
    }
    if (value.kind === "COMMAND") {
      for (const name of ["commandId", "scorePermille", "marginPermille"] as const) {
        if (value[name] === undefined) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when kind is COMMAND` });
        }
      }
    }
    if (value.kind === "REJECT") {
      for (const name of ["code"] as const) {
        if (value[name] === undefined) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when kind is REJECT` });
        }
      }
    }
    if (value.kind === "ERROR") {
      for (const name of ["code"] as const) {
        if (value[name] === undefined) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when kind is ERROR` });
        }
      }
    }
    if (value.kind === "CAPTURE") {
      for (const name of ["boot", "captureSeq", "imageBytes", "saved"] as const) {
        if (value[name] === undefined) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when kind is CAPTURE` });
        }
      }
    }
    if (value.kind === "CONFIG") {
      for (const name of ["code"] as const) {
        if (value[name] === undefined) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when kind is CONFIG` });
        }
      }
    }
  }) satisfies z.ZodType<EventPayload>;
