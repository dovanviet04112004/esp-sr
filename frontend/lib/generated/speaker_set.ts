// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/speaker_set.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** The people a board checks a command's voice against on the chip path, and whether it checks. */
export interface SpeakerSetPayload {
  version: number;
  check: boolean;
  speakers: {
    id: string;
    name: string;
  }[];
}

export const speakerSetSchema = z.strictObject({
  version: z.number().int().min(1).max(2147483647),
  check: z.boolean(),
  speakers: z.array(z.strictObject({
    id: z.string().max(9).regex(new RegExp("^spk_[0-9]{3,5}$", "u")),
    name: z.string().min(1).max(31),
  })).min(0).max(8),
}) satisfies z.ZodType<SpeakerSetPayload>;
