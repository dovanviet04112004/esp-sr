// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/detections.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** The boxes detect found in one capture, in the pixels of the picture it ran on. */
export interface DetectionsPayload {
  deviceId: string;
  boot: number;
  captureSeq: number;
  width: number;
  height: number;
  detectMs: number;
  boxes: {
    name: string;
    scorePermille: number;
    x1: number;
    y1: number;
    x2: number;
    y2: number;
  }[];
}

export const detectionsSchema = z.strictObject({
  deviceId: z.string().max(32).regex(new RegExp("^[A-Za-z0-9_-]{4,32}$", "u")),
  boot: z.number().int().min(0).max(4294967295),
  captureSeq: z.number().int().min(0).max(4294967295),
  width: z.number().int().min(1).max(65535),
  height: z.number().int().min(1).max(65535),
  detectMs: z.number().int().min(0).max(4294967295),
  boxes: z.array(z.strictObject({
    name: z.string().max(31).regex(new RegExp("^[^\\u0000-\\u001f]{1,31}$", "u")),
    scorePermille: z.number().int().min(0).max(1000),
    x1: z.number().int().min(0).max(65535),
    y1: z.number().int().min(0).max(65535),
    x2: z.number().int().min(0).max(65535),
    y2: z.number().int().min(0).max(65535),
  })).max(32),
}) satisfies z.ZodType<DetectionsPayload>;
