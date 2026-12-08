"use client";

import { useFormatter, useTranslations } from "next-intl";

import type { PhraseKind } from "@/components/samples/shared";
import { StatePill } from "@/components/ui/pill";

export const DATASET_ROLES = ["TRAIN", "VAL", "TEST"] as const;
export type DatasetRole = (typeof DATASET_ROLES)[number];
export const DATASET_STATES = ["FROZEN", "WITHDRAWN"] as const;
export type DatasetState = (typeof DATASET_STATES)[number];
export type JobStatus = "WAITING" | "QUEUED" | "RUNNING" | "CANCELLING" | "DONE" | "FAILED" | "CANCELLED";
export type SampleSource = "BOARD" | "BROWSER" | "IMPORT";

export interface RoleCount {
  role: DatasetRole;
  items: number;
  speakers: number;
  seconds: number;
}

export interface DatasetSpeaker {
  code: string;
  speakerId: string | null;
  role: DatasetRole | null;
  kept: boolean;
  reason: string | null;
  items: number;
  seconds: number;
}

export interface DatasetBuild {
  jobId: string;
  status: JobStatus;
  host: string | null;
  reason: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface DatasetRow {
  id: string;
  name: string;
  version: number;
  folder: string;
  note: string | null;
  items: number;
  speakers: number;
  seconds: number;
  roles: RoleCount[];
  createdBy: { id: string; name: string } | null;
  createdAt: string;
  withdrawnAt: string | null;
  withdrawnSpeaker: string | null;
  lastBuild: DatasetBuild | null;
}

export interface DatasetDetail extends DatasetRow {
  rule: {
    kinds: PhraseKind[];
    phrases: { id: string; text: string }[];
    speakers: { id: string; code: string }[];
    sources: SampleSource[];
    from: string | null;
    to: string | null;
  };
  valShare: number;
  testShare: number;
  allowAsr: boolean;
  manifestSha256: string;
  manifestBytes: number;
  speakerRoles: DatasetSpeaker[];
  builds: DatasetBuild[];
  machines: string[];
  uses: DatasetUse[];
}

/** What a dataset gives one model and whether its "Dùng để học" flag is on (KEHOACH 10.9). */
export interface DatasetUse {
  target: "COMMAND" | "WAKE";
  wakeId: string | null;
  wake: string | null;
  on: boolean;
  items: number;
  said: number;
  near: number;
  by: { id: string; name: string } | null;
  at: string | null;
  /** Flagged beside the datasets on for that model, the join would leave no test board unseen; null: no join offered. */
  roomSeen: boolean | null;
  testBoards: string[];
}

export interface DatasetPreview {
  name: string;
  version: number;
  folder: string;
  valShare: number;
  testShare: number;
  roles: RoleCount[];
  speakers: DatasetSpeaker[];
  leftOut: { reason: string; items: number }[];
  testBoards: string[];
  roomSeen: boolean;
}

export interface DatasetItem {
  id: string;
  sampleId: string | null;
  file: string;
  speaker: string;
  role: DatasetRole;
  source: SampleSource;
  textSource: "PHRASE" | "PERSON" | "ASR";
  text: string;
  timedWords: number;
  durationMs: number;
}

/** The query keys of the dataset pages; freezing or building rereads them all. */
export const DATASET_KEYS = {
  all: ["datasets"] as const,
  list: (filter: string) => ["datasets", "list", filter] as const,
  counts: ["datasets", "counts"] as const,
  one: (id: string) => ["datasets", "one", id] as const,
  items: (id: string, filter: string) => ["datasets", "items", id, filter] as const,
};

export function DatasetStatePill({ withdrawn }: { withdrawn: boolean }) {
  const t = useTranslations("datasets");
  return <StatePill tone={withdrawn ? "bad" : "good"}>{t(withdrawn ? "state_WITHDRAWN" : "state_FROZEN")}</StatePill>;
}

const BUILD_TONE = {
  DONE: "good",
  FAILED: "bad",
  CANCELLED: "idle",
  QUEUED: "waiting",
  RUNNING: "waiting",
  CANCELLING: "waiting",
  WAITING: "waiting",
} as const;

export function BuildPill({ status }: { status: JobStatus }) {
  const t = useTranslations("datasets");
  return <StatePill tone={BUILD_TONE[status]}>{t(`build_${status}`)}</StatePill>;
}

/** Durations as people read them: seconds under a minute, else minutes, else hours with one decimal. */
export function useLength() {
  const format = useFormatter();
  const t = useTranslations("datasets");
  return (seconds: number) =>
    seconds < 60
      ? t("lengthS", {
          value: format.number(seconds, { maximumFractionDigits: 1 }),
        })
      : seconds < 3600
        ? t("lengthMin", {
            value: format.number(seconds / 60, {
              maximumFractionDigits: 1,
            }),
          })
        : t("lengthH", {
            value: format.number(seconds / 3600, {
              maximumFractionDigits: 1,
            }),
          });
}

/** One role's count as "12 bản thu · 3 người · 2,5 phút". */
export function useRoleLine() {
  const t = useTranslations("datasets");
  const length = useLength();
  return (one: RoleCount) =>
    t("roleLine", {
      items: one.items,
      speakers: one.speakers,
      length: length(one.seconds),
    });
}
