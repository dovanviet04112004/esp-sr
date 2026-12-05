// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/sample_plan.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** The recording work of a board's own page (KEHOACH 10.7): the people the web gave this board, and the next open slots of each one's session, item person indexing people. Retained; version grows with every send; no people is no work. */
export interface SamplePlanPayload {
  version: number;
  seconds: number;
  people: {
    code: string;
    name: string;
  }[];
  items: ({
    takeId: string;
    person: number;
    text: string;
    style: "NORMAL" | "LOUD" | "SOFT" | "LOW_PITCH" | "HIGH_PITCH" | "FAR" | "NEAR";
    take: number;
    again: boolean;
  })[];
}

export const samplePlanSchema = z.strictObject({
  version: z.number().int().min(0).max(4294967295),
  seconds: z.number().int().min(1).max(30),
  people: z.array(z.strictObject({
    code: z.string().max(9).regex(new RegExp("^spk_[0-9]{3,5}$", "u")),
    name: z.string().min(1).max(32),
  })).max(8),
  items: z.array(z.strictObject({
    takeId: z.string().max(36).regex(new RegExp("^[A-Za-z0-9-]{1,36}$", "u")),
    person: z.number().int().min(0).max(7),
    text: z.string().min(1).max(48),
    style: z.enum(["NORMAL", "LOUD", "SOFT", "LOW_PITCH", "HIGH_PITCH", "FAR", "NEAR"]),
    take: z.number().int().min(1).max(10),
    again: z.boolean(),
  })).max(48),
}) satisfies z.ZodType<SamplePlanPayload>;
