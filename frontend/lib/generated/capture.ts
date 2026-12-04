// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/capture.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** One capture of board C, any of its commands: its full picture and, for a journal entry, its voice note, named by boot and seq; utcMs is the Unix ms of uptimeMs once the board has a clock, from GPS or the host, filled in later on the card when the clock came after the capture. Every capture runs detect; mode DETECT is a PHOTO, left on a card by firmware that ran detect on request only. */
export interface CapturePayload {
  deviceId: string;
  boot: number;
  captureSeq: number;
  mode: "PHOTO" | "DETECT" | "JOURNAL";
  uptimeMs: number;
  sentBoot: number;
  sentUptimeMs: number;
  late: boolean;
  imageBytes: number;
  sent: boolean;
  saved: boolean;
  noteMs: number;
  noteBytes: number;
  noteDropped: number;
  noteSaved: boolean;
  utcMs?: number;
}

export const captureSchema = z.strictObject({
  deviceId: z.string().max(32).regex(new RegExp("^[A-Za-z0-9_-]{4,32}$", "u")),
  boot: z.number().int().min(0).max(4294967295),
  captureSeq: z.number().int().min(0).max(4294967295),
  mode: z.enum(["PHOTO", "DETECT", "JOURNAL"]),
  uptimeMs: z.number().int().min(0).max(4294967295),
  sentBoot: z.number().int().min(0).max(4294967295),
  sentUptimeMs: z.number().int().min(0).max(4294967295),
  late: z.boolean(),
  imageBytes: z.number().int().min(0).max(4294967295),
  sent: z.boolean(),
  saved: z.boolean(),
  noteMs: z.number().int().min(0).max(4294967295),
  noteBytes: z.number().int().min(0).max(4294967295),
  noteDropped: z.number().int().min(0).max(4294967295),
  noteSaved: z.boolean(),
  utcMs: z.number().int().min(0).max(9007199254740991).optional(),
}) satisfies z.ZodType<CapturePayload>;
