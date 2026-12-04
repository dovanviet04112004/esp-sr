// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/transcript.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** A recording's words timed to the millisecond, as subtitles: segments, and each word with the segment it belongs to. */
export interface TranscriptPayload {
  text: string;
  source: "ASR" | "PHRASE" | "PERSON";
  model: string;
  segments: {
    startMs: number;
    endMs: number;
    text: string;
  }[];
  words: {
    startMs: number;
    endMs: number;
    word: string;
    segment: number;
  }[];
}

export const transcriptSchema = z.strictObject({
  text: z.string().max(8000),
  source: z.enum(["ASR", "PHRASE", "PERSON"]),
  model: z.string().max(128).regex(new RegExp("^[!-~]{1,128}$", "u")),
  segments: z.array(z.strictObject({
    startMs: z.number().int().min(0).max(4294967295),
    endMs: z.number().int().min(0).max(4294967295),
    text: z.string().max(1024),
  })).max(256),
  words: z.array(z.strictObject({
    startMs: z.number().int().min(0).max(4294967295),
    endMs: z.number().int().min(0).max(4294967295),
    word: z.string().max(64).regex(new RegExp("^[^\\u0000-\\u001f]{1,64}$", "u")),
    segment: z.number().int().min(0).max(255),
  })).max(2048),
}) satisfies z.ZodType<TranscriptPayload>;
