// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/entry.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** Which guided journal entry a capture belongs to and where in it (KEHOACH 3.22): the kind of work, the version of the activity_set it ran, the uptimeMs it began at, which with deviceId and boot names the entry, the action it answers, counted from 0, and which try of that action it was; step is the number of actions for a record that only closes. end, on the entry's last capture, says how it closed. */
export interface EntryPayload {
  activityId: string;
  version: number;
  startedMs: number;
  step: number;
  attempt: number;
  end?: "DONE" | "STOPPED" | "TIMEOUT";
}

export const entrySchema = z.strictObject({
  activityId: z.string().max(32).regex(new RegExp("^[a-z0-9_]{1,32}$", "u")),
  version: z.number().int().min(1).max(2147483647),
  startedMs: z.number().int().min(0).max(4294967295),
  step: z.number().int().min(0).max(5),
  attempt: z.number().int().min(0).max(255),
  end: z.enum(["DONE", "STOPPED", "TIMEOUT"]).optional(),
}) satisfies z.ZodType<EntryPayload>;
