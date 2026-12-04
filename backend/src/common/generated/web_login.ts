// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/web_login.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** The board's page asks the board for a session with the PIN the web set (KEHOACH 10.7): POST /api/login. */
export interface WebLoginPayload {
  pin: string;
}

export const webLoginSchema = z.strictObject({
  pin: z.string().max(6).regex(new RegExp("^[0-9]{6}$", "u")),
}) satisfies z.ZodType<WebLoginPayload>;
