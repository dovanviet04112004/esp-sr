// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/status.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** Retained online state of a board; the broker publishes the OFFLINE copy as its will; ip is where the board's own page answers on its network (KEHOACH 10.7). */
export interface StatusPayload {
  deviceId: string;
  state: "ONLINE" | "OFFLINE";
  fw?: string;
  chip?: string;
  board?: string;
  /** The product line the firmware was built for, as APP_PROJECT_KEY names it (KEHOACH 10.6). */
  project?: string;
  /** What the firmware can do: keys of contracts/features.yaml, built from its own Kconfig (KEHOACH 10.6). */
  features?: string[];
  models?: string;
  vision?: string;
  ip?: string;
  lastOtaResult?: "NONE" | "OK" | "NO_LINK" | "FETCH_FAILED" | "SIZE_MISMATCH" | "SHA256_MISMATCH" | "IMAGE_INVALID" | "WRITE_FAILED" | "ROLLED_BACK" | "REFUSED";
  /** Percent of the image the recovery app has written in its current try (KEHOACH 7.6); only the recovery app sends it. */
  otaProgressPct?: number;
}

export const statusSchema = z.strictObject({
  deviceId: z.string().max(32).regex(new RegExp("^[A-Za-z0-9_-]{4,32}$", "u")),
  state: z.enum(["ONLINE", "OFFLINE"]),
  fw: z.string().max(32).regex(new RegExp("^[0-9A-Za-z._+-]{1,32}$", "u")).optional(),
  chip: z.string().max(13).regex(new RegExp("^esp32[a-z0-9]{0,8}$", "u")).optional(),
  board: z.string().max(1).regex(new RegExp("^[A-Z]$", "u")).optional(),
  project: z.string().max(24).regex(new RegExp("^[a-z][a-z0-9_]{1,23}$", "u")).optional(),
  features: z.array(z.string().max(12).regex(new RegExp("^[a-z][a-z0-9_]{1,11}$", "u"))).max(10).optional(),
  models: z.string().max(32).regex(new RegExp("^[0-9A-Za-z._+-]{1,32}$", "u")).optional(),
  vision: z.string().max(32).regex(new RegExp("^[0-9A-Za-z._+-]{1,32}$", "u")).optional(),
  ip: z.string().max(15).regex(new RegExp("^[0-9]{1,3}(\\.[0-9]{1,3}){3}$", "u")).optional(),
  lastOtaResult: z.enum(["NONE", "OK", "NO_LINK", "FETCH_FAILED", "SIZE_MISMATCH", "SHA256_MISMATCH", "IMAGE_INVALID", "WRITE_FAILED", "ROLLED_BACK", "REFUSED"]).optional(),
  otaProgressPct: z.number().int().min(0).max(100).optional(),
}) satisfies z.ZodType<StatusPayload>;
