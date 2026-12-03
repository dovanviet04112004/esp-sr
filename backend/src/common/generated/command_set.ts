// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/command_set.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** The closed set of commands a board recognises; one line of text per command. */
export interface CommandSetPayload {
  version: number;
  commands: {
    id: string;
    text: string;
    response?: string;
  }[];
}

export const commandSetSchema = z.strictObject({
  version: z.number().int().min(1).max(2147483647),
  commands: z.array(z.strictObject({
    id: z.string().max(32).regex(new RegExp("^[a-z0-9_]{1,32}$", "u")),
    text: z.string().min(1).max(64),
    response: z.string().max(32).regex(new RegExp("^[a-z0-9_]{1,32}$", "u")).optional(),
  })).min(1).max(64),
}) satisfies z.ZodType<CommandSetPayload>;
