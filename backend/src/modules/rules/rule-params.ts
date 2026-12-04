import type { RuleTrigger } from "@prisma/client";
import { z } from "zod";

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const MINUTES_IN_WEEK = 10_080;

/** Each trigger's own parameters (KEHOACH 10.11); the form sends them as one object, checked here and nowhere else. */
export const RULE_PARAMS = {
  DEVICE_OFFLINE: z.strictObject({ minutes: z.number().int().min(1).max(MINUTES_IN_WEEK) }),
  GPS_LOST: z.strictObject({}),
  ANTENNA_OPEN: z.strictObject({}),
  TEMP_ABOVE: z.strictObject({ celsius: z.number().min(-40).max(125) }),
  ADC_ABOVE: z.strictObject({ channel: z.number().int().min(0).max(3), mv: z.number().int().min(0).max(5000) }),
  IR_ACTIVE: z.strictObject({ from: z.string().regex(HHMM), to: z.string().regex(HHMM) }),
  GEOFENCE_EXIT: z.strictObject({ lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180), radiusM: z.number().int().min(10).max(100_000) }),
  DETECTION: z.strictObject({ className: z.string().regex(/^[a-z][a-z ]{0,63}$/), minScore: z.number().min(0).max(1) }),
  JOB_FAILED: z.strictObject({}),
  SAMPLES_WAITING: z.strictObject({ hours: z.number().int().min(1).max(720) }),
  DAILY_SILENT: z.strictObject({ hour: z.number().int().min(0).max(23) }),
} satisfies Record<RuleTrigger, z.ZodType>;

export type RuleParams<T extends RuleTrigger> = z.infer<(typeof RULE_PARAMS)[T]>;

/** Judged on each up/sensors of a board in scope. */
export const SENSOR_TRIGGERS: RuleTrigger[] = ["GPS_LOST", "ANTENNA_OPEN", "TEMP_ABOVE", "ADC_ABOVE", "IR_ACTIVE", "GEOFENCE_EXIT"];
/** Judged by the sweep, since nothing arrives to say they happened. */
export const SWEPT_TRIGGERS: RuleTrigger[] = ["DEVICE_OFFLINE", "JOB_FAILED", "SAMPLES_WAITING", "DAILY_SILENT"];
/** About the system, not a board: only whole-system scope, and no order can go to a board. */
export const BOARDLESS_TRIGGERS: RuleTrigger[] = ["JOB_FAILED", "SAMPLES_WAITING"];
