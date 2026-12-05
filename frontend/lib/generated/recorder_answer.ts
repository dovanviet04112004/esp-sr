// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/recorder_answer.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** The server's answer to recorder_ask (KEHOACH 10.7): ADDED with the person's code once they are on the board's work, DONE when their part of this work is closed, FULL when eight people are on it, NO_WORK when the board has none, REFUSED when the ask breaks the rules; never a sentence for a reader. */
export interface RecorderAnswerPayload {
  state: "ADDED" | "DONE" | "FULL" | "NO_WORK" | "REFUSED";
  code?: string;
}

export const recorderAnswerSchema = z.strictObject({
  state: z.enum(["ADDED", "DONE", "FULL", "NO_WORK", "REFUSED"]),
  code: z.string().max(9).regex(new RegExp("^spk_[0-9]{3,5}$", "u")).optional(),
})
  .superRefine((value, ctx) => {
    if (value.state === "ADDED") {
      for (const name of ["code"] as const) {
        if (value[name] === undefined) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when state is ADDED` });
        }
      }
    }
  }) satisfies z.ZodType<RecorderAnswerPayload>;
