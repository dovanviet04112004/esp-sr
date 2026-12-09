// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/quality.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** The check of a picture just taken, on the frame detect ran on (KEHOACH 3.19): whether it falls short, why, in the rules' order, and its numbers. mainPermille is the share of the picture detect's biggest box covers, absent with no box or no detect; checkMs is how long the check took on the board, absent from firmware before 0.1.14. */
export interface QualityPayload {
  ok: boolean;
  reasons: ("DARK" | "BRIGHT" | "BLURRY" | "NOTHING" | "SMALL" | "CUT")[];
  brightness: number;
  brightPermille: number;
  sharpness: number;
  mainPermille?: number;
  checkMs?: number;
}

export const qualitySchema = z.strictObject({
  ok: z.boolean(),
  reasons: z.array(z.enum(["DARK", "BRIGHT", "BLURRY", "NOTHING", "SMALL", "CUT"])).max(6),
  brightness: z.number().int().min(0).max(255),
  brightPermille: z.number().int().min(0).max(1000),
  sharpness: z.number().int().min(0).max(4294967295),
  mainPermille: z.number().int().min(0).max(1000).optional(),
  checkMs: z.number().int().min(0).max(65535).optional(),
}) satisfies z.ZodType<QualityPayload>;
