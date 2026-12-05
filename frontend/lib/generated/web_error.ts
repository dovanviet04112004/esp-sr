// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/web_error.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** Why the board refused what its page asked (KEHOACH 10.7): PIN_UNSET, PIN_WRONG, PIN_LOCKED, TOKEN_EXPIRED, TAKE_UNKNOWN, VISION_BUSY, NOT_RECORDING, SAMPLE_FAIL, BOARD_BUSY, SET_REFUSED, CLAIM_OFFLINE, SIGN_UP_OFFLINE, NO_BLUETOOTH, and PAGE_TAKEN to a page whose socket another page took, which then stays away until asked back; the page turns the code into words. */
export interface WebErrorPayload {
  code: string;
}

export const webErrorSchema = z.strictObject({
  code: z.string().max(32).regex(new RegExp("^[A-Z0-9_]{1,32}$", "u")),
}) satisfies z.ZodType<WebErrorPayload>;
