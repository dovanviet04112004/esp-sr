// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/ack.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** The server keeps every part one capture's record names: the board may drop that capture's pending mark. */
export interface AckPayload {
  boot: number;
  captureSeq: number;
}

export const ackSchema = z.strictObject({
  boot: z.number().int().min(0).max(4294967295),
  captureSeq: z.number().int().min(0).max(4294967295),
}) satisfies z.ZodType<AckPayload>;
