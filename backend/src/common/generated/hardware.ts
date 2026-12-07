// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/hardware.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** What a board is made of and where each part sits, sent retained on every connect after up/status (KEHOACH 10.6). */
export interface HardwarePayload {
  deviceId: string;
  chip: string;
  board: string;
  flashBytes?: number;
  psramBytes?: number;
  parts: {
    kind: string;
    model: string;
    count: number;
    /** Its driver came up at boot. */
    up: boolean;
  }[];
  pins: {
    name: string;
    gpio: number;
    part: string;
  }[];
}

export const hardwareSchema = z.strictObject({
  deviceId: z.string().max(32).regex(new RegExp("^[A-Za-z0-9_-]{4,32}$", "u")),
  chip: z.string().max(13).regex(new RegExp("^esp32[a-z0-9]{0,8}$", "u")),
  board: z.string().max(1).regex(new RegExp("^[A-Z]$", "u")),
  flashBytes: z.number().int().min(0).max(4294967295).optional(),
  psramBytes: z.number().int().min(0).max(4294967295).optional(),
  parts: z.array(z.strictObject({
    kind: z.string().max(12).regex(new RegExp("^[a-z][a-z0-9_]{1,11}$", "u")),
    model: z.string().max(20).regex(new RegExp("^[A-Za-z0-9 ._+-]{1,20}$", "u")),
    count: z.number().int().min(1).max(8),
    up: z.boolean(),
  })).max(16),
  pins: z.array(z.strictObject({
    name: z.string().max(12).regex(new RegExp("^[A-Z][A-Z0-9_]{1,11}$", "u")),
    gpio: z.number().int().min(0).max(63),
    part: z.string().max(12).regex(new RegExp("^[a-z][a-z0-9_]{1,11}$", "u")),
  })).max(40),
}) satisfies z.ZodType<HardwarePayload>;
