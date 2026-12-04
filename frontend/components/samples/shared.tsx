"use client";

import { useTranslations } from "next-intl";

import { StatePill, type Tone } from "@/components/ui/pill";
import type { TranscriptPayload } from "@/lib/generated/transcript";

export const SAMPLE_STATUSES = ["PENDING", "ACCEPTED", "REJECTED", "REVIEW"] as const;
export type SampleStatus = (typeof SAMPLE_STATUSES)[number];
export const SAMPLE_STYLES = ["NORMAL", "LOUD", "SOFT", "FAR", "NEAR"] as const;
export type SampleStyle = (typeof SAMPLE_STYLES)[number];
export type PhraseKind = "WAKE" | "COMMAND";
export const CONSENT_STATES = ["VALID", "EXPIRED", "REVOKED", "NONE"] as const;
export type ConsentState = (typeof CONSENT_STATES)[number];
export const CONSENT_PURPOSES = ["TRAINING", "EVALUATION", "SPEAKER_ID"] as const;
export type ConsentPurpose = (typeof CONSENT_PURPOSES)[number];
export const REGIONS = ["BAC", "TRUNG", "NAM"] as const;
export type Region = (typeof REGIONS)[number];

export interface PhraseRow {
  id: string;
  text: string;
  kind: PhraseKind;
  commandId: string | null;
  active: boolean;
  samples: number;
  accepted: number;
  createdAt: string;
}

export interface SpeakerRow {
  id: string;
  code: string;
  name: string | null;
  region: Region | null;
  birthYear: number | null;
  consent: ConsentState;
  samples: number;
  accepted: number;
  erasedAt: string | null;
}

export interface ConsentRow {
  id: string;
  purposes: ConsentPurpose[];
  scope: string;
  signedOn: string;
  expiresOn: string | null;
  revokedAt: string | null;
  state: ConsentState;
  recordedBy: string | null;
}

export interface SpeakerDetail extends SpeakerRow {
  note: string | null;
  consents: ConsentRow[];
  review: number;
  rejected: number;
  createdAt: string;
}

/** One sample as the api answers it (KEHOACH 10.8). */
export interface SampleRow {
  id: string;
  source: "BOARD" | "BROWSER" | "IMPORT";
  sessionId: string | null;
  speaker: { id: string; code: string; name: string | null };
  phrase: { id: string; text: string; kind: PhraseKind } | null;
  style: SampleStyle | null;
  take: number;
  durationMs: number;
  status: SampleStatus;
  reason: string | null;
  heard: string | null;
  cer: number | null;
  transcript: TranscriptPayload | null;
  audioLink: string;
  reviewedBy: string | null;
  createdAt: string;
}

export interface SampleCounts extends Record<SampleStatus | "all", number> {
  acceptCer: number;
  rejectCer: number;
}

export interface SessionSlot {
  phraseId: string;
  style: SampleStyle;
  take: number;
  sample: SampleRow | null;
}

export interface SessionRow {
  id: string;
  speaker: { id: string; code: string; name: string | null };
  source: "BROWSER" | "BOARD";
  done: number;
  total: number;
  openedAt: string;
  closedAt: string | null;
  openedBy: string | null;
}

/** The board of a session recorded through one (KEHOACH 10.7). */
export interface SessionDevice {
  deviceId: string;
  name: string | null;
  online: boolean;
}

/** A press of Thu on a board session; MISSED is an ASKED past its time. */
export interface BoardTakeRow {
  id: string;
  phraseId: string;
  style: SampleStyle;
  take: number;
  seconds: number;
  state: "ASKED" | "RECORDED" | "FAILED" | "MISSED";
  reason: string | null;
  sampleId: string | null;
  askedAt: string;
  expiresAt: string;
}

export interface SessionDetail extends SessionRow {
  phrases: { id: string; text: string; kind: PhraseKind }[];
  styles: SampleStyle[];
  takes: number;
  maxSeconds: number;
  slots: SessionSlot[];
  device: SessionDevice | null;
  boardTake: BoardTakeRow | null;
}

/** The query keys of the speaker pages; a change to a speaker rereads them all. */
export const SPEAKER_KEYS = {
  all: ["speakers"] as const,
  list: (filter: string) => ["speakers", "list", filter] as const,
  counts: ["speakers", "counts"] as const,
  one: (id: string) => ["speakers", "one", id] as const,
};

/** Today in the browser's own zone, as a date field holds it. */
export function localDay(at = new Date()): string {
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
}

const STATUS_TONE: Record<SampleStatus, Tone> = { PENDING: "idle", ACCEPTED: "good", REJECTED: "bad", REVIEW: "waiting" };
const CONSENT_TONE: Record<ConsentState, Tone> = { VALID: "good", EXPIRED: "waiting", REVOKED: "bad", NONE: "idle" };

/** A sample's state as a word and a tone (KEHOACH 10.12 rule 2). */
export function SampleStatusPill({ status }: { status: SampleStatus }) {
  const t = useTranslations("samples");
  return <StatePill tone={STATUS_TONE[status]}>{t(`status_${status}`)}</StatePill>;
}

export function ConsentPill({ state }: { state: ConsentState }) {
  const t = useTranslations("speakers");
  return <StatePill tone={CONSENT_TONE[state]}>{t(`consent_${state}`)}</StatePill>;
}

/** Words for a sample's style, the reason it was turned down, and a speaker named by both name and code. */
export function useSampleWords() {
  const t = useTranslations("samples");
  return {
    style: (style: SampleStyle | null) => (style ? t(`style_${style}`) : "—"),
    reason: (reason: string | null) => (reason && t.has(`reason_${reason}` as never) ? t(`reason_${reason}` as never) : (reason ?? "")),
    speaker: (speaker: { code: string; name: string | null }) => (speaker.name ? `${speaker.name} · ${speaker.code}` : speaker.code),
  };
}
