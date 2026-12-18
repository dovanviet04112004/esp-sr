"use client";

import { Banner } from "@cloudflare/kumo";
import { CameraRotateIcon, SpeakerHighIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useCallback, useMemo } from "react";

import { StatePill } from "@/components/ui/pill";
import { api } from "@/lib/api";
import { env } from "@/lib/env";
import { fold, stampOptions } from "@/lib/format";
import type { TranscriptPayload } from "@/lib/generated/transcript";
import type { Page } from "@/lib/socket";

export type CaptureMode = "PHOTO" | "JOURNAL";
export type CaptureClock = "BOARD" | "RECEIVED" | "RUN" | "UNKNOWN";

export interface CaptureBox {
  name: string;
  scorePermille: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** The reasons a picture falls short, in the rules' order of quality.schema.json (KEHOACH 3.19). */
export const QUALITY_REASONS = ["DARK", "BRIGHT", "BLURRY", "NOTHING", "SMALL", "CUT"] as const;
export type QualityReason = (typeof QUALITY_REASONS)[number];

/** The board's check of a picture just taken, as the record carried it. */
export interface CaptureQuality {
  ok: boolean;
  reasons: QualityReason[];
  brightness: number;
  brightPermille: number;
  sharpness: number;
  mainPermille?: number;
}

export type EntryState = "OPEN" | "DONE" | "STOPPED" | "TIMEOUT";

/** One action of a guided entry: what was asked, by class name, and whether a capture answered it. */
export interface EntryAction {
  kind: "PHOTO" | "NOTE";
  objects: string[];
  ok: boolean;
  tries: number;
}

/** One capture of a guided entry, tries that fell short and its note included, in the order they were taken. */
export interface EntryShot {
  id: string;
  step: number | null;
  listedAt: string;
  imageLink: string | null;
  imageComing: boolean;
  noteMs: number;
  ok: boolean | null;
}

/** The piece of work a capture belongs to; one a person filed has neither actions nor other shots (KEHOACH 10.17). */
export interface CaptureEntry {
  id: string;
  activityId: string | null;
  name: string;
  guided: boolean;
  state: EntryState;
  step: number | null;
  attempt: number | null;
  actions: EntryAction[];
  shots: EntryShot[];
}

/** One capture as GET /captures answers it (KEHOACH 10.12); a guided entry is one row, its picture and its note together. */
export interface CaptureRow {
  id: string;
  device: { deviceId: string; name: string | null };
  boot: number;
  captureSeq: number;
  mode: CaptureMode;
  takenAt: string | null;
  clock: CaptureClock;
  listedAt: string;
  receivedAt: string;
  late: boolean;
  imageLink: string | null;
  /** The record is in and the picture is not: the board is sending it, or will from its card (KEHOACH 10.6). */
  imageComing: boolean;
  noteLink: string | null;
  noteComing: boolean;
  noteMs: number;
  noteText: string | null;
  /** Who spoke the note (KEHOACH 10.18): code null is nobody near enough; null itself is not scored yet. */
  noteSpeaker: { code: string | null; name: string | null; score: number | null } | null;
  /** The capture that holds the note: itself, or the one that took it for the same entry. */
  noteId: string;
  width: number | null;
  height: number | null;
  detectMs: number | null;
  visionVersion: string | null;
  boxes: CaptureBox[];
  quality: CaptureQuality | null;
  entry: CaptureEntry | null;
}

export interface CaptureDetail extends CaptureRow {
  imageBytes: number;
  noteBytes: number;
  noteDropped: number;
  sensors: Record<string, unknown> | null;
  /** The note's words timed to the millisecond; null until the asr service hears it (KEHOACH 10.8). */
  transcript: TranscriptPayload | null;
}

export interface BoardCount {
  deviceId: string;
  name: string | null;
  count: number;
}

export interface CaptureCounts {
  total: number;
  boxes: number;
  modes: Record<CaptureMode, number>;
  qualities: { SHORT: number; OK: number };
  /** Each kind of work, and NO_ACTIVITY for captures under none. */
  activities: { key: string; name: string | null; count: number }[];
  labels: Record<string, number>;
  versions: Record<string, number>;
  devices: BoardCount[];
  waiting: BoardCount[];
}

export type CapturePage = Page<CaptureRow>;

export const PERMILLE = 1000;
/** The filter's word for captures under no kind of work (KEHOACH 10.17). */
export const NO_ACTIVITY = "NONE";

/** A signed link the api hands out, opened against the api's root (KEHOACH 10.14). */
export function mediaUrl(link: string): string {
  return `${env.NEXT_PUBLIC_API_URL}${link}`;
}

/** A class's Vietnamese label as the api keeps it (KEHOACH 10.9). */
export interface DetectLabel {
  name: string;
  label: string;
  source: "BUILTIN" | "PACKAGE" | "PERSON";
}

export const LABEL_KEYS = { all: ["detect-labels"] as const };
const kLabelsFreshMs = 60_000;
// The table holds Vietnamese labels; another language reads the model's own class names.
const kLabelledLocale = "vi";

function useLabels(): Record<string, string> {
  const locale = useLocale();
  const held = useQuery({ queryKey: LABEL_KEYS.all, queryFn: () => api<{ rows: DetectLabel[] }>("/detect-labels"), staleTime: kLabelsFreshMs });
  return useMemo(
    () => Object.fromEntries((held.data?.rows ?? []).map((one) => [one.name, locale === kLabelledLocale ? one.label : one.name])),
    [held.data, locale],
  );
}

/** A class as people read it: its Vietnamese label from the api, or the model's own name for a class without one. */
export function useClassName(): (name: string) => string {
  const labels = useLabels();
  return useCallback((name: string) => labels[name] ?? name, [labels]);
}

/** The classes whose label or own name holds the typed text, folded, which the web sends along with a search (KEHOACH 10.12). */
export function useClassesMatching(): (typed: string) => string[] {
  const labels = useLabels();
  return useCallback(
    (typed: string) => {
      const needle = fold(typed.trim());
      if (needle === "") {
        return [];
      }
      return Object.entries(labels)
        .filter(([name, label]) => fold(label).includes(needle) || fold(name).includes(needle))
        .map(([name]) => name);
    },
    [labels],
  );
}

/** The classes a capture holds, each once, best score first. */
export function classesOf(boxes: CaptureBox[]): string[] {
  return [...new Set(boxes.map((box) => box.name))];
}

// An entry a board is still leading is a few minutes old; one still open after this was cut off.
const kLiveMs = 15 * 60_000;

/** What a guided entry is short of, or that it is still under way; a picture that fell short says so on its own. */
function lackOf({ entry, quality, listedAt }: Pick<CaptureRow, "entry" | "quality" | "listedAt">): "LIVE" | "PHOTO" | "NOTE" | null {
  if (!entry?.guided) {
    return null;
  }
  if (entry.state === "OPEN" && Date.now() - new Date(listedAt).getTime() < kLiveMs) {
    return "LIVE";
  }
  return entry.actions.find((one) => !one.ok && !(one.kind === "PHOTO" && quality?.ok === false))?.kind ?? null;
}

/** The first reason a picture falls short, wrapped inside a tile narrower than its words, what its entry still lacks, a voice
 *  note mark when the capture carries one, and a pill when it came late from the card. */
export function CapturePills({ row }: { row: Pick<CaptureRow, "noteLink" | "noteComing" | "late" | "quality" | "entry" | "listedAt"> }) {
  const t = useTranslations("captures");
  const first = row.quality && !row.quality.ok ? row.quality.reasons[0] : undefined;
  const lack = lackOf(row);
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {first ? (
        <StatePill tone="bad" className="max-w-full flex-initial rounded-xl text-balance whitespace-normal">
          {t("qualityShort", { reason: t(`reason_${first}`) })}
        </StatePill>
      ) : null}
      {lack ? <StatePill tone={lack === "LIVE" ? "idle" : "waiting"}>{t(`entry_${lack}`)}</StatePill> : null}
      {row.noteLink || row.noteComing ? (
        <span className="inline-flex text-kumo-subtle" title={t("hasNote")}>
          <SpeakerHighIcon size={16} aria-label={t("hasNote")} />
        </span>
      ) : null}
      {row.late ? <StatePill tone="idle">{t("late")}</StatePill> : null}
    </span>
  );
}

/** Why the board scored a picture short and what to do about each reason; nothing for a sound or unscored one. */
export function QualityBanner({ quality }: { quality: CaptureQuality | null }) {
  const t = useTranslations("captures");
  if (!quality || quality.ok) {
    return null;
  }
  return (
    <Banner
      variant="alert"
      icon={<CameraRotateIcon weight="fill" />}
      title={t("qualityTitle")}
      description={
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {quality.reasons.map((reason) => (
            <li key={reason}>
              <span className="font-medium">{t(`reason_${reason}`)}</span>
              {`: ${t(`advice_${reason}`)}`}
            </li>
          ))}
        </ul>
      }
    />
  );
}

/** When the board took a capture, or a word for why that is unknown (KEHOACH 3.19). */
export function useTakenAt(): (row: Pick<CaptureRow, "takenAt">, style?: "short" | "long") => string {
  const t = useTranslations("captures");
  const format = useFormatter();
  return (row, style = "short") => {
    if (!row.takenAt) {
      return t("takenUnknown");
    }
    const at = new Date(row.takenAt);
    return style === "long" ? format.dateTime(at, { dateStyle: "medium", timeStyle: "medium" }) : format.dateTime(at, stampOptions(at));
  };
}
