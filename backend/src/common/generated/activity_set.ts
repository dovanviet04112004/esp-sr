// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/activity_set.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** The kinds of work a board guides a journal entry through (KEHOACH 3.22), each a list of actions taken in order: a picture, or a spoken note. names lists detect's class names once and a picture's names index it, none asking for no object; checks holds quality's reasons as bits, in that enum's order; skipAfter is how many pictures may fall short before the action can be skipped, 0 at any time, absent never; a clip is the first eight hex digits of its WAV's sha256, absent while nobody has spoken it. While it holds any activity the board listens for these alone, and for its command set when it holds none. Retained; version grows with every send. */
export interface ActivitySetPayload {
  version: number;
  names: string[];
  lines: {
    good?: string;
    dark?: string;
    bright?: string;
    blurry?: string;
    small?: string;
    cut?: string;
    skip?: string;
    stopped?: string;
    unfinished?: string;
    shooting?: string;
    skipped?: string;
    skip_later?: string;
    skip_never?: string;
    updating?: string;
  };
  activities: ({
    id: string;
    text: string;
    openClip?: string;
    doneClip?: string;
    actions: ({
      kind: "PHOTO" | "NOTE";
      names: number[];
      checks: number;
      skipAfter?: number;
      askClip?: string;
      missingClip?: string;
    })[];
  })[];
}

export const activitySetSchema = z.strictObject({
  version: z.number().int().min(1).max(2147483647),
  names: z.array(z.string().max(31).regex(new RegExp("^[^\\u0000-\\u001f]{1,31}$", "u"))).max(16),
  lines: z.strictObject({
    good: z.string().max(8).regex(new RegExp("^[0-9a-f]{8}$", "u")).optional(),
    dark: z.string().max(8).regex(new RegExp("^[0-9a-f]{8}$", "u")).optional(),
    bright: z.string().max(8).regex(new RegExp("^[0-9a-f]{8}$", "u")).optional(),
    blurry: z.string().max(8).regex(new RegExp("^[0-9a-f]{8}$", "u")).optional(),
    small: z.string().max(8).regex(new RegExp("^[0-9a-f]{8}$", "u")).optional(),
    cut: z.string().max(8).regex(new RegExp("^[0-9a-f]{8}$", "u")).optional(),
    skip: z.string().max(8).regex(new RegExp("^[0-9a-f]{8}$", "u")).optional(),
    stopped: z.string().max(8).regex(new RegExp("^[0-9a-f]{8}$", "u")).optional(),
    unfinished: z.string().max(8).regex(new RegExp("^[0-9a-f]{8}$", "u")).optional(),
    shooting: z.string().max(8).regex(new RegExp("^[0-9a-f]{8}$", "u")).optional(),
    skipped: z.string().max(8).regex(new RegExp("^[0-9a-f]{8}$", "u")).optional(),
    skip_later: z.string().max(8).regex(new RegExp("^[0-9a-f]{8}$", "u")).optional(),
    skip_never: z.string().max(8).regex(new RegExp("^[0-9a-f]{8}$", "u")).optional(),
    updating: z.string().max(8).regex(new RegExp("^[0-9a-f]{8}$", "u")).optional(),
  }),
  activities: z.array(z.strictObject({
    id: z.string().max(32).regex(new RegExp("^[a-z0-9_]{1,32}$", "u")),
    text: z.string().min(1).max(32),
    openClip: z.string().max(8).regex(new RegExp("^[0-9a-f]{8}$", "u")).optional(),
    doneClip: z.string().max(8).regex(new RegExp("^[0-9a-f]{8}$", "u")).optional(),
    actions: z.array(z.strictObject({
      kind: z.enum(["PHOTO", "NOTE"]),
      names: z.array(z.number().int().min(0).max(15)).max(4),
      checks: z.number().int().min(0).max(63),
      skipAfter: z.number().int().min(0).max(9).optional(),
      askClip: z.string().max(8).regex(new RegExp("^[0-9a-f]{8}$", "u")).optional(),
      missingClip: z.string().max(8).regex(new RegExp("^[0-9a-f]{8}$", "u")).optional(),
    })).min(1).max(5),
  })).max(12),
}) satisfies z.ZodType<ActivitySetPayload>;
