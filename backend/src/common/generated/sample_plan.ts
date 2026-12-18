// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/sample_plan.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** The recording work of a board's own page (KEHOACH 10.7): what each person records when the board has work, the board's people with their voice, region and birth year, with or without work, and the next open slots of each one's session, item person indexing people. Retained; version grows with every send; no work is no work; enrol is a person's voice enrolment when one is open (KEHOACH 10.18). */
export interface SamplePlanPayload {
  version: number;
  seconds: number;
  work?: {
    phrases: number;
    styles: number;
    takes: number;
    /** Look-alikes of the wake word each person reads once, absent when none (KEHOACH 10.7). */
    near?: number;
  };
  people: ({
    code: string;
    name: string;
    gender?: "MALE" | "FEMALE";
    region?: "BAC" | "TRUNG" | "NAM";
    birthYear?: number;
    /** The server holds a voiceprint of the person for the extractor it runs (KEHOACH 10.18). */
    voiceprint?: boolean;
  })[];
  items: ({
    takeId: string;
    person: number;
    text: string;
    style: "NORMAL" | "LOUD" | "SOFT" | "LOW_PITCH" | "HIGH_PITCH" | "FAR" | "NEAR";
    take: number;
    again: boolean;
    /** A slot of the enrolment: its part-th command, or its part-th passage of contracts/enrol/vi.json. */
    enrol?: "COMMAND" | "PASSAGE";
    part?: number;
    /** This slot's longest take, in place of the plan's seconds. */
    seconds?: number;
  })[];
  /** The voice enrolment open on the board (KEHOACH 10.18): whose it is; its slots in items carry enrol and part, the passages' words come with the firmware from contracts/enrol/vi.json. */
  enrol?: {
    person: number;
  };
}

export const samplePlanSchema = z.strictObject({
  version: z.number().int().min(0).max(4294967295),
  seconds: z.number().int().min(1).max(30),
  work: z.strictObject({
    phrases: z.number().int().min(1).max(10000),
    styles: z.number().int().min(1).max(7),
    takes: z.number().int().min(1).max(10),
    near: z.number().int().min(1).max(10000).optional(),
  }).optional(),
  people: z.array(z.strictObject({
    code: z.string().max(9).regex(new RegExp("^spk_[0-9]{3,5}$", "u")),
    name: z.string().min(1).max(32),
    gender: z.enum(["MALE", "FEMALE"]).optional(),
    region: z.enum(["BAC", "TRUNG", "NAM"]).optional(),
    birthYear: z.number().int().min(1900).max(2100).optional(),
    voiceprint: z.boolean().optional(),
  })).max(8),
  items: z.array(z.strictObject({
    takeId: z.string().max(36).regex(new RegExp("^[A-Za-z0-9-]{1,36}$", "u")),
    person: z.number().int().min(0).max(7),
    text: z.string().min(1).max(48),
    style: z.enum(["NORMAL", "LOUD", "SOFT", "LOW_PITCH", "HIGH_PITCH", "FAR", "NEAR"]),
    take: z.number().int().min(1).max(10),
    again: z.boolean(),
    enrol: z.enum(["COMMAND", "PASSAGE"]).optional(),
    part: z.number().int().min(1).max(10).optional(),
    seconds: z.number().int().min(1).max(30).optional(),
  })).max(48),
  enrol: z.strictObject({
    person: z.number().int().min(0).max(7),
  }).optional(),
}) satisfies z.ZodType<SamplePlanPayload>;
