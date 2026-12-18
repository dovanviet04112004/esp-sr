"use client";

import { cn, Radio } from "@cloudflare/kumo";
import { CheckIcon } from "@phosphor-icons/react";
import { useTranslations } from "next-intl";

import { StatePill, type Tone } from "@/components/ui/pill";
import type { TranscriptPayload } from "@/lib/generated/transcript";
import type { CommandSetKind } from "@/lib/socket";

export const SAMPLE_STATUSES = ["PENDING", "ACCEPTED", "REJECTED", "REVIEW"] as const;
export type SampleStatus = (typeof SAMPLE_STATUSES)[number];
export const SAMPLE_STYLES = ["NORMAL", "LOUD", "SOFT", "LOW_PITCH", "HIGH_PITCH", "FAR", "NEAR"] as const;
export type SampleStyle = (typeof SAMPLE_STYLES)[number];
// The voice styles keep a person about a metre away; the distance styles move them (KEHOACH 10.7).
const VOICE_STYLES: readonly SampleStyle[] = ["NORMAL", "LOUD", "SOFT", "LOW_PITCH", "HIGH_PITCH"];
const DISTANCE_STYLES: readonly SampleStyle[] = ["FAR", "NEAR"];
export const TAKE_CHOICES = [1, 2, 3] as const;
export type PhraseKind = "WAKE" | "WAKE_NEAR" | "COMMAND";
export const CONSENT_STATES = ["VALID", "EXPIRED", "REVOKED", "NONE"] as const;
export type ConsentState = (typeof CONSENT_STATES)[number];
export const CONSENT_PURPOSES = ["TRAINING", "EVALUATION", "SPEAKER_ID"] as const;
export type ConsentPurpose = (typeof CONSENT_PURPOSES)[number];
export const REGIONS = ["BAC", "TRUNG", "NAM"] as const;
export type Region = (typeof REGIONS)[number];
export const GENDERS = ["MALE", "FEMALE"] as const;
export type Gender = (typeof GENDERS)[number];

export interface PhraseRow {
  id: string;
  text: string;
  kind: PhraseKind;
  commandId: string | null;
  /** The wake phrase a WAKE_NEAR phrase sounds like; null for the other kinds. */
  wake: { id: string; text: string } | null;
  /** For a WAKE phrase, its look-alikes in use; 0 for the other kinds. */
  near: number;
  /** For a COMMAND phrase, the sets whose boards listen for it; none once no set has it (KEHOACH 10.7). */
  sets: { id: string; name: string }[];
  active: boolean;
  samples: number;
  accepted: number;
  createdAt: string;
}

export interface PhraseCounts {
  /** Wake words in use and the commands of every set. */
  toRecord: number;
  wakes: number;
  commands: number;
  /** Commands no set has any more. */
  unused: number;
  sets: { id: string; name: string; count: number }[];
}

/** One phrase to pick for recording work; the same phrase under two sets carries one id (KEHOACH 10.7). */
export interface PhraseChoice {
  id: string;
  text: string;
  near: number;
  accepted: number;
}

export interface PhraseChoices {
  wakes: PhraseChoice[];
  sets: { id: string; name: string; kind: CommandSetKind; phrases: PhraseChoice[] }[];
}

export const PHRASE_KEYS = {
  all: ["phrases"] as const,
  list: (filter: string) => ["phrases", "list", filter] as const,
  counts: ["phrases", "counts"] as const,
  choices: ["phrases", "choices"] as const,
};

export interface SpeakerRow {
  id: string;
  code: string;
  name: string | null;
  gender: Gender | null;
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
  /** The server's voiceprints of the person, one per extractor; current is the one the speaker service runs (KEHOACH 10.18). */
  voiceprints: { model: string; speechMs: number; createdAt: string; current: boolean }[];
  /** The boards the person is or was one of the people of; removedAt says since when they left one. */
  boards: { deviceId: string; name: string | null; addedAt: string; removedAt: string | null }[];
  /** Their code before they left a board and were added back as a new person. */
  formerCode: string | null;
}

/** What a sample's downloads are called: whose voice, then the sample. */
export function sampleFileName(sample: Pick<SampleRow, "id" | "speaker">): string {
  return `mau-${sample.speaker.code}-${sample.id.slice(0, 8)}`;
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

/** The board of a session recorded through one (KEHOACH 10.7). */
export interface SessionDevice {
  deviceId: string;
  name: string | null;
  online: boolean;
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
  device: SessionDevice | null;
}

export interface SessionDetail extends SessionRow {
  phrases: { id: string; text: string; kind: PhraseKind }[];
  styles: SampleStyle[];
  takes: number;
  maxSeconds: number;
  slots: SessionSlot[];
}

/** A work's samples by what the check made of them (KEHOACH 10.8). */
export interface Verdicts {
  accepted: number;
  rejected: number;
  review: number;
  checking: number;
}

/** One board's recording work (KEHOACH 10.7): what each person reads, how many signed up, how far they all are. */
export interface WorkRow {
  id: string;
  device: SessionDevice;
  phrases: number;
  near: number;
  styles: SampleStyle[];
  takes: number;
  people: number;
  done: number;
  total: number;
  verdicts: Verdicts;
  openedAt: string;
  openedBy: string | null;
  closedAt: string | null;
}

/** Somebody who signed up on a board, as their voice and their part of the board's work. */
export interface WorkSpeaker {
  id: string;
  code: string;
  name: string | null;
  gender: Gender | null;
  region: Region | null;
}

export interface WorkPerson {
  speaker: WorkSpeaker;
  consent: "VALID" | "MISSING";
  sessionId: string;
  done: number;
  total: number;
  nextStyle: SampleStyle | null;
  verdicts: Verdicts;
  open: boolean;
}

export interface WorkDetail extends WorkRow {
  recorders: WorkPerson[];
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

/** A voice in words, as "Giọng nữ · miền Nam"; what was never said is left out. */
export function useVoice() {
  const t = useTranslations("speakers");
  return (one: { gender: Gender | null; region: Region | null }) =>
    [one.gender ? t(`gender_${one.gender}`) : null, one.region ? t(`regionOf_${one.region}`) : null].filter(Boolean).join(" · ");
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

/** Đọc kiểu nào: the styles as toggles, voice styles then distances; picked keeps SAMPLE_STYLES's order so slots go style
 *  by style in that order. How to read each one is the board's prompt, so here one line says where to stand. */
export function StylePicker({ picked, onChange }: { picked: SampleStyle[]; onChange: (next: SampleStyle[]) => void }) {
  const t = useTranslations("samples");
  const toggle = (style: SampleStyle) => onChange(SAMPLE_STYLES.filter((one) => (one === style ? !picked.includes(style) : picked.includes(one))));
  const chips = (styles: readonly SampleStyle[]) =>
    styles.map((style) => {
      const on = picked.includes(style);
      return (
        <button
          key={style}
          type="button"
          aria-pressed={on}
          title={t(`styleHow_${style}`)}
          onClick={() => toggle(style)}
          className={cn(
            "inline-flex min-h-9 items-center gap-1 rounded-full px-3 text-sm font-medium pointer-coarse:min-h-11",
            on ? "bg-kumo-tint text-kumo-default ring-2 ring-kumo-brand" : "text-kumo-subtle ring-1 ring-kumo-line hover:bg-kumo-tint",
          )}
        >
          {on ? <CheckIcon size={14} weight="bold" aria-hidden /> : null}
          {t(`style_${style}`)}
        </button>
      );
    });
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
      <legend className="mb-1 p-0 font-medium">{t("stylesPick")}</legend>
      <div className="flex flex-wrap items-center gap-2">
        {chips(VOICE_STYLES)}
        <span className="mx-1 h-6 w-px bg-kumo-hairline" aria-hidden />
        {chips(DISTANCE_STYLES)}
      </div>
      <p className="m-0 text-sm text-pretty text-kumo-subtle">{picked.length === 0 ? t("stylesNone") : t("stylesWhere")}</p>
    </fieldset>
  );
}

/** Mỗi câu mỗi kiểu đọc mấy lần: one, two or three takes. */
export function TakesPicker({ takes, onChange }: { takes: number; onChange: (next: number) => void }) {
  const t = useTranslations("samples");
  return (
    <Radio.Group legend={t("takesPick")} orientation="horizontal" value={String(takes)} onValueChange={(next) => onChange(Number(next))}>
      {TAKE_CHOICES.map((one) => (
        <Radio.Item key={one} value={String(one)} label={t("takesCount", { count: one })} />
      ))}
    </Radio.Group>
  );
}
