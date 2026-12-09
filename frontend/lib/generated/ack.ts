// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/ack.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** The server keeps every part one capture's record names, or one whole card file: the board may drop that capture's or that file's pending mark. A capture's ack carries its captureSeq, a file's its kind and fileSeq (KEHOACH 3.20). */
export interface AckPayload {
  boot: number;
  captureSeq?: number;
  kind?: "NAV" | "TRACK";
  fileSeq?: number;
}

export const ackSchema = z.strictObject({
  boot: z.number().int().min(0).max(4294967295),
  captureSeq: z.number().int().min(0).max(4294967295).optional(),
  kind: z.enum(["NAV", "TRACK"]).optional(),
  fileSeq: z.number().int().min(0).max(4294967295).optional(),
})
  .superRefine((value, ctx) => {
    if (value.kind === "NAV") {
      for (const name of ["fileSeq"] as const) {
        if (value[name] === undefined) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when kind is NAV` });
        }
      }
    }
    if (value.kind === "TRACK") {
      for (const name of ["fileSeq"] as const) {
        if (value[name] === undefined) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when kind is TRACK` });
        }
      }
    }
  }) satisfies z.ZodType<AckPayload>;
