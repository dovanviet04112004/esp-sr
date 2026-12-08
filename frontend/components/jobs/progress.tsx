"use client";

import { Meter } from "@cloudflare/kumo";
import { useFormatter, useTranslations } from "next-intl";

import { StatePill, type Tone } from "@/components/ui/pill";

export const JOB_STATUSES = ["WAITING", "QUEUED", "RUNNING", "CANCELLING", "DONE", "FAILED", "CANCELLED"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

/** A job as the api answers it (KEHOACH 10.9). */
export interface Job {
  id: string;
  goal: string;
  group: string;
  params: string[];
  gpu: boolean;
  status: JobStatus;
  progress: number | null;
  host: string | null;
  commit: string | null;
  exitCode: number | null;
  reason: string | null;
  logChunks: number;
  newRuns: string[];
  createdBy: { id: string; name: string } | null;
  /** The chain the job is a step of, its place counted from 0. */
  chain: { id: string; chain: string; step: number; steps: number } | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  beatAt: string | null;
}

const TONE: Record<JobStatus, Tone> = {
  WAITING: "waiting",
  QUEUED: "waiting",
  RUNNING: "good",
  CANCELLING: "waiting",
  DONE: "good",
  FAILED: "bad",
  CANCELLED: "idle",
};

/** Whether a job or a chain can still change, so its page keeps reading it. */
export function stillGoing(job: Pick<Job, "status">): boolean {
  return job.status === "WAITING" || job.status === "QUEUED" || job.status === "RUNNING" || job.status === "CANCELLING";
}

export function JobStatePill({ status }: { status: JobStatus }) {
  const t = useTranslations("jobs");
  return <StatePill tone={TONE[status]}>{t(`status_${status}`)}</StatePill>;
}

/** How long a job ran, or has run so far. */
export function useRanFor(): (job: Pick<Job, "startedAt" | "finishedAt">, now: number) => string | null {
  const format = useFormatter();
  return (job, now) => {
    if (!job.startedAt) {
      return null;
    }
    const seconds = Math.max(0, ((job.finishedAt ? Date.parse(job.finishedAt) : now) - Date.parse(job.startedAt)) / 1000);
    const [value, unit] = seconds >= 3600 ? [seconds / 3600, "hour"] : seconds >= 60 ? [seconds / 60, "minute"] : [seconds, "second"];
    return format.number(value, { style: "unit", unit, unitDisplay: "short", maximumFractionDigits: unit === "second" ? 0 : 1 });
  };
}

/** The bar of a job that reports PROGRESS; nothing for one that does not. */
export function JobProgress({ job }: { job: Pick<Job, "progress" | "status"> }) {
  const t = useTranslations("jobs");
  if (job.progress === null || !stillGoing(job)) {
    return null;
  }
  return <Meter label={t("progress")} value={Math.round(job.progress * 100)} />;
}

/** A chain as the api lists it: its steps counted, the first not done named (KEHOACH 10.9). */
export interface Chain {
  id: string;
  chain: string;
  group: string;
  params: string[];
  gpu: boolean;
  status: JobStatus;
  host: string | null;
  run: string | null;
  steps: number;
  done: number;
  current: { step: number; goal: string; status: JobStatus } | null;
  createdBy: { id: string; name: string } | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface ChainStep {
  id: string;
  step: number;
  goal: string;
  gpu: boolean;
  status: JobStatus;
  params: string[];
  needs: string[];
  makesRun: boolean;
  takesRun: boolean;
  makesLadder: boolean;
  makesRelease: boolean;
  exitCode: number | null;
  reason: string | null;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface LadderRow {
  row: string;
  choosable: boolean;
  figures: Record<string, number | string>;
}

/** A release a chain's release step sent: made by it, or found already kept. */
export interface ChainRelease {
  id: string;
  kind: "FIRMWARE" | "MODELS";
  chip: string;
  board: string;
  version: string;
  madeHere: boolean;
}

export interface ChainDetail extends Chain {
  stepRows: ChainStep[];
  retryOfId: string | null;
  ladder: LadderRow[];
  releases: ChainRelease[];
}

const STEP_KINDS = ["join", "features", "train", "ptq", "thresholds", "deploy", "pack", "import", "eval"] as const;

/** A chain step's name in the reader's language, from the kind its goal ends in; the goal itself otherwise. */
export function useStepName(): (goal: string) => string {
  const t = useTranslations("training");
  return (goal) => {
    const kind = STEP_KINDS.find((one) => goal.endsWith(`-${one}`));
    return kind ? t(`step_${kind}`) : goal;
  };
}

/** A model's name in the reader's language, as the training cards show it; its catalogue key otherwise. */
export function useModelName(): (model: string) => string {
  const t = useTranslations("training");
  return (model) => (t.has(`model_${model}`) ? t(`model_${model}` as never) : model);
}

/** The day a run was made, from the date its folder name starts with (ml/artifacts/<branch>/runs/YYYYMMDD_...). */
export function runDay(run: string): Date | null {
  const name = run.split("/").at(-1) ?? "";
  const day = /^(\d{4})(\d{2})(\d{2})_/.exec(name);
  return day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])) : null;
}
