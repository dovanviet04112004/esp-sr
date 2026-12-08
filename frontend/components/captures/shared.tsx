"use client";

import { SpeakerHighIcon } from "@phosphor-icons/react";
import { useFormatter, useMessages, useTranslations } from "next-intl";
import { useCallback } from "react";

import { StatePill } from "@/components/ui/pill";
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

/** One capture as GET /captures answers it (KEHOACH 10.12). */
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
  thumbLink: string | null;
  noteLink: string | null;
  noteMs: number;
  noteText: string | null;
  width: number | null;
  height: number | null;
  detectMs: number | null;
  boxes: CaptureBox[];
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
  labels: Record<string, number>;
  devices: BoardCount[];
  waiting: BoardCount[];
}

export type CapturePage = Page<CaptureRow>;

export const PERMILLE = 1000;

/** A signed link the api hands out, opened against the api's root (KEHOACH 10.14). */
export function mediaUrl(link: string): string {
  return `${env.NEXT_PUBLIC_API_URL}${link}`;
}

function useLabels(): Record<string, string> {
  return (useMessages() as { detectClasses: Record<string, string> }).detectClasses;
}

/** A class as people read it: its Vietnamese label from messages/, or the model's own name for a class the table lacks. */
export function useClassName(): (name: string) => string {
  const labels = useLabels();
  return useCallback((name: string) => labels[name] ?? name, [labels]);
}

/** The classes whose label or own name holds the typed text, folded: the api holds no label table, so the web sends
 *  these along with a search (KEHOACH 10.12). */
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

/** A voice note mark when the capture carries one, and a pill when it came late from the card. */
export function CapturePills({ row }: { row: Pick<CaptureRow, "noteLink" | "late"> }) {
  const t = useTranslations("captures");
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {row.noteLink ? (
        <span className="inline-flex text-kumo-subtle" title={t("hasNote")}>
          <SpeakerHighIcon size={16} aria-label={t("hasNote")} />
        </span>
      ) : null}
      {row.late ? <StatePill tone="idle">{t("late")}</StatePill> : null}
    </span>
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
