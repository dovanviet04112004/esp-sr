"use client";

import { useFormatter, useTranslations } from "next-intl";

import { useClassName } from "@/components/captures/shared";

export const RULE_TRIGGERS = [
  "DEVICE_OFFLINE",
  "DROPS_ABOVE",
  "RAM_LOW",
  "RSSI_WEAK",
  "GPS_LOST",
  "ANTENNA_OPEN",
  "TEMP_ABOVE",
  "ADC_ABOVE",
  "IR_ACTIVE",
  "GEOFENCE_EXIT",
  "DETECTION",
  "CAPTURE_STUCK",
  "JOB_FAILED",
  "OTA_FAILED",
  "SAMPLES_WAITING",
  "DAILY_SILENT",
] as const;
export type RuleTrigger = (typeof RULE_TRIGGERS)[number];
/** About the system, not a board: whole-system scope only, staff only (KEHOACH 10.11). */
export const BOARDLESS: readonly RuleTrigger[] = ["JOB_FAILED", "SAMPLES_WAITING"];
export const RULE_ACTIONS = ["NOTIFY", "TODO", "CAPTURE"] as const;
export type RuleAction = (typeof RULE_ACTIONS)[number];
export type RuleScope = "ALL" | "GROUP" | "OWNER" | "DEVICE";
export type RuleParams = Record<string, number | string>;

export interface RuleRow {
  id: string;
  name: string;
  active: boolean;
  scope: RuleScope;
  group: { id: string; name: string } | null;
  owner: { id: string; name: string } | null;
  deviceId: string | null;
  trigger: RuleTrigger;
  params: RuleParams;
  action: RuleAction;
  cooldownMin: number;
  createdBy: { id: string; name: string };
  createdAt: string;
  lastFiredAt: string | null;
}

export interface RuleDetail extends RuleRow {
  fires: { subject: string; deviceId: string | null; detail: Record<string, unknown>; firedAt: string }[];
}

/** The query keys of the rules page; a change to a rule rereads them all. */
export const RULE_KEYS = {
  all: ["rules"] as const,
  list: (filter: string) => ["rules", "list", filter] as const,
  one: (id: string) => ["rules", "one", id] as const,
};

/** The parameters a trigger starts with in the form, the ones the api asks for (KEHOACH 10.11). */
export const PARAM_START: Record<RuleTrigger, RuleParams> = {
  DEVICE_OFFLINE: { minutes: 10 },
  DROPS_ABOVE: { count: 100 },
  RAM_LOW: { kib: 40 },
  RSSI_WEAK: { dbm: -80 },
  GPS_LOST: {},
  ANTENNA_OPEN: {},
  TEMP_ABOVE: { celsius: 45 },
  ADC_ABOVE: { channel: 0, mv: 3000 },
  IR_ACTIVE: { from: "22:00", to: "06:00" },
  GEOFENCE_EXIT: { lat: 21.0285, lon: 105.8542, radiusM: 200 },
  DETECTION: { className: "person", minScore: 0.5 },
  CAPTURE_STUCK: { hours: 6 },
  JOB_FAILED: {},
  OTA_FAILED: {},
  SAMPLES_WAITING: { hours: 24 },
  DAILY_SILENT: { hour: 8 },
};

const PERCENT = 100;

/** A rule's trigger as one line, its numbers in place: "Board offline quá 10 phút". */
export function useTriggerLine(): (trigger: RuleTrigger, params: RuleParams) => string {
  const t = useTranslations("rules");
  const className = useClassName();
  const format = useFormatter();
  return (trigger, params) =>
    t(`summary_${trigger}`, {
      ...params,
      className: typeof params.className === "string" ? className(params.className) : "",
      score: typeof params.minScore === "number" ? format.number(params.minScore * PERCENT, { maximumFractionDigits: 0 }) : "",
    });
}
