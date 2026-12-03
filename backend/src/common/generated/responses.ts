// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/responses.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** Spoken replies by id; baked into LittleFS, not an MQTT payload. */
export interface ResponsesPayload {
  version: number;
  responses: {
    id: string;
    text: string;
  }[];
}

export const responsesSchema = z.strictObject({
  version: z.number().int().min(1).max(2147483647),
  responses: z.array(z.strictObject({
    id: z.string().max(32).regex(new RegExp("^[a-z0-9_]{1,32}$", "u")),
    text: z.string().min(1).max(128),
  })).min(1).max(64),
}) satisfies z.ZodType<ResponsesPayload>;
