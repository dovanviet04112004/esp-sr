// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/web_state.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

import { type SamplePlanPayload, samplePlanSchema } from "./sample_plan.js";
import { type SampleResultPayload, sampleResultSchema } from "./sample_result.js";

/** What the board pushes to its page over the WebSocket whenever one part changes (KEHOACH 10.7): which board it is, whether it has a session with the server, the work as sample_plan holds it, the take that runs, the last take's fate on the board, and the newest results as sample_result holds them. */
export interface WebStatePayload {
  deviceId: string;
  online: boolean;
  plan?: SamplePlanPayload;
  recording?: {
    takeId: string;
    elapsedMs: number;
    seconds: number;
  };
  done?: {
    takeId: string;
    saved: boolean;
    sent: boolean;
    code?: string;
  };
  results: SampleResultPayload[];
}

export const webStateSchema = z.strictObject({
  deviceId: z.string().max(32).regex(new RegExp("^[A-Za-z0-9_-]{4,32}$", "u")),
  online: z.boolean(),
  plan: samplePlanSchema.optional(),
  recording: z.strictObject({
    takeId: z.string().max(36).regex(new RegExp("^[A-Za-z0-9-]{1,36}$", "u")),
    elapsedMs: z.number().int().min(0).max(4294967295),
    seconds: z.number().int().min(1).max(30),
  }).optional(),
  done: z.strictObject({
    takeId: z.string().max(36).regex(new RegExp("^[A-Za-z0-9-]{1,36}$", "u")),
    saved: z.boolean(),
    sent: z.boolean(),
    code: z.string().max(32).regex(new RegExp("^[A-Z0-9_]{1,32}$", "u")).optional(),
  }).optional(),
  results: z.array(sampleResultSchema).max(8),
}) satisfies z.ZodType<WebStatePayload>;
