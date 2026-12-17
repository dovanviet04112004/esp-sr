// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/clip_ask.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** A board asks for one chunk of a voice clip its activity_set names (KEHOACH 3.22): index counts chunks of journal.yaml's clips.payload_bytes; the answer comes on down/clip, its seq the clip's eight digits as a number. */
export interface ClipAskPayload {
  deviceId: string;
  clip: string;
  index: number;
}

export const clipAskSchema = z.strictObject({
  deviceId: z.string().max(32).regex(new RegExp("^[A-Za-z0-9_-]{4,32}$", "u")),
  clip: z.string().max(8).regex(new RegExp("^[0-9a-f]{8}$", "u")),
  index: z.number().int().min(0).max(65535),
}) satisfies z.ZodType<ClipAskPayload>;
