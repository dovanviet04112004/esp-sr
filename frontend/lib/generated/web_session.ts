// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/web_session.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** The board's answer to a right PIN (KEHOACH 10.7): the token GET /api/ws takes, and how long it lives unused. */
export interface WebSessionPayload {
  token: string;
  expiresInS: number;
}

export const webSessionSchema = z.strictObject({
  token: z.string().max(32).regex(new RegExp("^[0-9a-f]{32}$", "u")),
  expiresInS: z.number().int().min(1).max(86400),
}) satisfies z.ZodType<WebSessionPayload>;
