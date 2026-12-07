// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/recorder_answer.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** The server's answer to recorder_ask (KEHOACH 10.7), with the op it answers: ADDED with the person's code, EDITED, REMOVED, FULL when the board has eight people, NOT_FOUND when the code is not one of the board's people, NO_OWNER when the board is linked to no account, REFUSED when the ask breaks the rules; never a sentence for a reader. */
export interface RecorderAnswerPayload {
  op: "ADD" | "EDIT" | "REMOVE";
  state: "ADDED" | "EDITED" | "REMOVED" | "FULL" | "NOT_FOUND" | "NO_OWNER" | "REFUSED";
  code?: string;
}

export const recorderAnswerSchema = z.strictObject({
  op: z.enum(["ADD", "EDIT", "REMOVE"]),
  state: z.enum(["ADDED", "EDITED", "REMOVED", "FULL", "NOT_FOUND", "NO_OWNER", "REFUSED"]),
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
