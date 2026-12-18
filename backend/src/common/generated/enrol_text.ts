// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/enrol_text.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** The passages a person reads on the board's page to enrol their voice (KEHOACH 10.18), in order; version is the Unix second they were last edited. Retained; a board with a card keeps the message whole as the page's GET /api/enrol. */
export interface EnrolTextPayload {
  version: number;
  passages: string[];
}

export const enrolTextSchema = z.strictObject({
  version: z.number().int().min(1).max(4294967295),
  passages: z.array(z.string().min(1).max(400)).min(1).max(3),
}) satisfies z.ZodType<EnrolTextPayload>;
