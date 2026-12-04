// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/sample_result.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** How the server judged one sample a board recorded for its work (KEHOACH 10.7, 10.8): a verdict and a reason code, the words the checker heard cut to 48 characters; never a sentence for a reader. */
export interface SampleResultPayload {
  takeId: string;
  verdict: "ACCEPTED" | "REJECTED" | "REVIEW" | "FAILED";
  reason?: string;
  heard?: string;
}

export const sampleResultSchema = z.strictObject({
  takeId: z.string().max(36).regex(new RegExp("^[A-Za-z0-9-]{1,36}$", "u")),
  verdict: z.enum(["ACCEPTED", "REJECTED", "REVIEW", "FAILED"]),
  reason: z.string().max(32).regex(new RegExp("^[A-Z0-9_]{1,32}$", "u")).optional(),
  heard: z.string().max(48).optional(),
}) satisfies z.ZodType<SampleResultPayload>;
