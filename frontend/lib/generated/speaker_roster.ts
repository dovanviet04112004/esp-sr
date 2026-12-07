// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/speaker_roster.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** Retained copy of the speakers a board holds: who has a voiceprint, and an enrolment under way. */
export interface SpeakerRosterPayload {
  deviceId: string;
  version: number;
  check: boolean;
  speakers: {
    id: string;
    name: string;
    enrolled: boolean;
  }[];
  enrollingId?: string;
  enrolCount?: number;
}

export const speakerRosterSchema = z.strictObject({
  deviceId: z.string().max(32).regex(new RegExp("^[A-Za-z0-9_-]{4,32}$", "u")),
  version: z.number().int().min(0).max(2147483647),
  check: z.boolean(),
  speakers: z.array(z.strictObject({
    id: z.string().max(9).regex(new RegExp("^spk_[0-9]{3,5}$", "u")),
    name: z.string().min(1).max(31),
    enrolled: z.boolean(),
  })).min(0).max(8),
  enrollingId: z.string().max(9).regex(new RegExp("^spk_[0-9]{3,5}$", "u")).optional(),
  enrolCount: z.number().int().min(0).max(255).optional(),
}) satisfies z.ZodType<SpeakerRosterPayload>;
