// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/status.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** Retained online state of a board; the broker publishes the OFFLINE copy as its will. */
export interface StatusPayload {
  deviceId: string;
  state: "ONLINE" | "OFFLINE";
  fw?: string;
}

export const statusSchema = z.strictObject({
  deviceId: z.string().max(32).regex(new RegExp("^[A-Za-z0-9_-]{4,32}$", "u")),
  state: z.enum(["ONLINE", "OFFLINE"]),
  fw: z.string().max(32).regex(new RegExp("^[0-9A-Za-z._+-]{1,32}$", "u")).optional(),
}) satisfies z.ZodType<StatusPayload>;
