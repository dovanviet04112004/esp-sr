"use client";

import { useFormatter, useTranslations } from "next-intl";

import { CHIP_NAME } from "@/components/devices/shared";
import { runDay, useModelName } from "@/components/jobs/progress";
import { Link } from "@/i18n/navigation";

export const RELEASE_KINDS = ["FIRMWARE", "MODELS", "VISION"] as const;
export type ReleaseKind = (typeof RELEASE_KINDS)[number];

/** How an offer of a release stands for a board, as the api reads it from the board's reports (KEHOACH 10.10). */
export type RolloutState = "DONE" | "WAITING" | "EXPIRED" | "UPDATING" | "STUCK" | "ROLLED_BACK" | "FAILED" | "INTERRUPTED";

// A state the api gains fails typecheck here until it has a label.
const STATE_LABEL = {
  DONE: "state_DONE",
  WAITING: "state_WAITING",
  EXPIRED: "state_EXPIRED",
  UPDATING: "state_UPDATING",
  STUCK: "state_STUCK",
  ROLLED_BACK: "state_ROLLED_BACK",
  FAILED: "state_FAILED",
  INTERRUPTED: "state_INTERRUPTED",
} as const satisfies Record<RolloutState, string>;

function isRolloutState(code: string): code is RolloutState {
  return code in STATE_LABEL;
}

/** An offer's state in a few words; a code this web does not know yet reads as itself. */
export function useRolloutStateName(): (state: string) => string {
  const t = useTranslations("rollouts");
  return (state) => (isRolloutState(state) ? t(STATE_LABEL[state]) : state);
}

export interface ReleaseRow {
  id: string;
  /** Boards taken in, of its chip and board, that run it by their last report. */
  running: number;
  kind: ReleaseKind;
  chip: string;
  board: string;
  version: string;
  sizeBytes: number;
  sha256: string;
  minFwVersion: string | null;
  note: string | null;
  /** The machine whose token sent it; null only on the hand uploads made before machines sent releases. */
  machine: string | null;
  commit: string | null;
  /** The training run whose release step made it, and that run's folder then. */
  chain: { id: string; chain: string } | null;
  run: string | null;
  createdAt: string;
  createdBy: { id: string; name: string } | null;
}

export interface ModelEntry {
  name: string;
  kind: string;
  sizeBytes: number;
  sha256: string;
  inFlash: boolean;
}

/** What the file's own header said when the api took it; one of the three is set, by kind. */
export interface ReleaseContents {
  firmware: { projectName: string; idfVersion: string; builtAt: string; signed: boolean } | null;
  models: { formatVer: number; gridHash: string; entries: ModelEntry[] } | null;
  vision?: { formatVer: number; name: string; inputSize: number; scorePermille: number; topK: number; classes: string[] } | null;
}

export interface Release extends ReleaseRow {
  contents: ReleaseContents;
}

export const RELEASE_KEYS = {
  list: ["releases", "list"] as const,
  counts: ["releases", "counts"] as const,
  one: ["releases", "one"] as const,
};

const KIB = 1024;
const MIB = KIB * KIB;
const kCommitShown = 8;

/** A file's size as people read it: KiB below a mebibyte, MiB above. */
export function useBytes(): (bytes: number) => string {
  const format = useFormatter();
  return (bytes) =>
    bytes < MIB
      ? `${format.number(bytes / KIB, { maximumFractionDigits: 1 })} KiB`
      : `${format.number(bytes / MIB, { maximumFractionDigits: 1 })} MiB`;
}

/** The chip and board kind a release is for, as "ESP32-S3 · board C". */
export function ReleaseTarget({ chip, board }: { chip: string; board: string }) {
  const t = useTranslations("releases");
  return <span className="whitespace-nowrap">{`${CHIP_NAME[chip] ?? chip} · ${t("boardLabel", { board })}`}</span>;
}

export function shortCommit(commit: string): string {
  return commit.slice(0, kCommitShown);
}

/** Where a release came from in a few words: the training run that made it, the make goal a machine ran, or a hand. */
export function useSourceName(): (release: ReleaseRow) => string {
  const t = useTranslations("releases");
  const modelName = useModelName();
  return (release) =>
    release.chain
      ? t("sourceChain", { model: modelName(release.chain.chain) })
      : release.machine
        ? t(`sourceMake_${release.kind}`)
        : t("sourceHand");
}

/** The second line under a source: the machine and commit, or the person of a hand upload. */
export function sourceDetail(release: ReleaseRow): string {
  if (!release.machine) {
    return release.createdBy?.name ?? "";
  }
  return [release.machine, release.commit ? shortCommit(release.commit) : null].filter(Boolean).join(" · ");
}

/** A release's source as a fact on its page: the training run links to its own page. */
export function ReleaseSource({ release }: { release: ReleaseRow }) {
  const t = useTranslations("releases");
  const format = useFormatter();
  const sourceName = useSourceName();
  if (!release.chain) {
    return <span className={release.machine ? "font-mono text-sm" : undefined}>{sourceName(release)}</span>;
  }
  const day = release.run ? runDay(release.run) : null;
  return (
    <Link href={`/training/${release.chain.id}`} className="text-kumo-link hover:underline">
      {day ? t("sourceChainOn", { name: sourceName(release), day: format.dateTime(day, { dateStyle: "short" }) }) : sourceName(release)}
    </Link>
  );
}
