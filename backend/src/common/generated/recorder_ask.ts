// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/recorder_ask.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** The owner keeps a board's people on its own page, behind the settings password (KEHOACH 10.7): ADD a person with their name, a male or female voice, the region they speak with, their birth year when given, and the consent they ticked; EDIT the person code names, the same fields but the consent; REMOVE the person code names from the board; ENROL opens the voice enrolment of the person code names (KEHOACH 10.18). The server answers with recorder_answer. */
export interface RecorderAskPayload {
  op: "ADD" | "EDIT" | "REMOVE" | "ENROL";
  code?: string;
  name?: string;
  gender?: "MALE" | "FEMALE";
  region?: "BAC" | "TRUNG" | "NAM";
  birthYear?: number;
  consent?: boolean;
}

export const recorderAskSchema = z.strictObject({
  op: z.enum(["ADD", "EDIT", "REMOVE", "ENROL"]),
  code: z.string().max(9).regex(new RegExp("^spk_[0-9]{3,5}$", "u")).optional(),
  name: z.string().min(1).max(32).optional(),
  gender: z.enum(["MALE", "FEMALE"]).optional(),
  region: z.enum(["BAC", "TRUNG", "NAM"]).optional(),
  birthYear: z.number().int().min(1900).max(2100).optional(),
  consent: z.boolean().optional(),
})
  .superRefine((value, ctx) => {
    if (value.op === "ADD") {
      for (const name of ["name", "gender", "region", "consent"] as const) {
        if (value[name] === undefined) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when op is ADD` });
        }
      }
    }
    if (value.op === "EDIT") {
      for (const name of ["code", "name", "gender", "region"] as const) {
        if (value[name] === undefined) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when op is EDIT` });
        }
      }
    }
    if (value.op === "REMOVE") {
      for (const name of ["code"] as const) {
        if (value[name] === undefined) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when op is REMOVE` });
        }
      }
    }
    if (value.op === "ENROL") {
      for (const name of ["code"] as const) {
        if (value[name] === undefined) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when op is ENROL` });
        }
      }
    }
  }) satisfies z.ZodType<RecorderAskPayload>;
