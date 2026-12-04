// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/claim_ask.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** A board asks for the link its owner-to-be opens to take it, when somebody on the board's own page asks (KEHOACH 10.6). */
export interface ClaimAskPayload {
  deviceId: string;
}

export const claimAskSchema = z.strictObject({
  deviceId: z.string().max(32).regex(new RegExp("^[A-Za-z0-9_-]{4,32}$", "u")),
}) satisfies z.ZodType<ClaimAskPayload>;
