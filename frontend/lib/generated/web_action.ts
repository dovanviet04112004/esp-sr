// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/web_action.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** What the board's page asks over its WebSocket (KEHOACH 10.7): record one slot of the work, or stop the take that runs. */
export interface WebActionPayload {
  op: "RECORD" | "STOP";
  takeId?: string;
}

export const webActionSchema = z.strictObject({
  op: z.enum(["RECORD", "STOP"]),
  takeId: z.string().max(36).regex(new RegExp("^[A-Za-z0-9-]{1,36}$", "u")).optional(),
})
  .superRefine((value, ctx) => {
    if (value.op === "RECORD") {
      for (const name of ["takeId"] as const) {
        if (value[name] === undefined) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when op is RECORD` });
        }
      }
    }
  }) satisfies z.ZodType<WebActionPayload>;
