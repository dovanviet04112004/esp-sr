// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/board_ticket.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** The board's own broker ticket (KEHOACH 10.6): a JWT the api signed for this deviceId, kept in NVS device/mqtt_pass and used as the MQTT password from the next connect; expiresAt in Unix seconds. */
export interface BoardTicketPayload {
  token: string;
  expiresAt: number;
}

export const boardTicketSchema = z.strictObject({
  token: z.string().min(16).max(512).regex(new RegExp("^[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$", "u")),
  expiresAt: z.number().int().min(0).max(4294967295),
}) satisfies z.ZodType<BoardTicketPayload>;
