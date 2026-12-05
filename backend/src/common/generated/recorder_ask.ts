// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/recorder_ask.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** Somebody standing at a board signs up on its own page to record the board's work (KEHOACH 10.7): their name, a male or female voice, the region they speak with, their birth year when given, and whether they ticked the consent; the server answers with recorder_answer. */
export interface RecorderAskPayload {
  name: string;
  gender: "MALE" | "FEMALE";
  region: "BAC" | "TRUNG" | "NAM";
  birthYear?: number;
  consent: boolean;
}

export const recorderAskSchema = z.strictObject({
  name: z.string().min(1).max(32),
  gender: z.enum(["MALE", "FEMALE"]),
  region: z.enum(["BAC", "TRUNG", "NAM"]),
  birthYear: z.number().int().min(1900).max(2100).optional(),
  consent: z.boolean(),
}) satisfies z.ZodType<RecorderAskPayload>;
