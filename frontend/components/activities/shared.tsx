"use client";

import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { api } from "@/lib/api";
import { JOURNAL_TEMPLATES, type JournalLineKey } from "@/lib/generated/journal";

export type ActionKind = "PHOTO" | "NOTE";
/** The checks staff tick for a picture, in the rules' order; not finding the object comes with asking for one. */
export const PHOTO_CHECKS = ["DARK", "BRIGHT", "BLURRY", "SMALL", "CUT"] as const;
export type PhotoCheck = (typeof PHOTO_CHECKS)[number];
/** The two that judge the object's own box, so they need one to be asked for. */
export const OBJECT_CHECKS: readonly PhotoCheck[] = ["SMALL", "CUT"];
export type ActivitySlot = "OPEN" | "ASK" | "MISSING" | "DONE";

/** Where a line's clip stands, as the api tells it (KEHOACH 10.17). */
export interface VoiceStanding {
  id: string | null;
  state: "QUEUED" | "MAKING" | "READY" | "FAILED";
  seconds: number | null;
  link: string | null;
  error: string | null;
}

export interface SpokenLine {
  text: string;
  voice: VoiceStanding;
}

export interface ActivityObject {
  name: string;
  label: string;
}

/** A class to pick, and the boards whose model does not know it. */
export interface ObjectChoice extends ActivityObject {
  missing: number;
  missingOn: string[];
}

export interface ActivityAction {
  kind: ActionKind;
  objects: ActivityObject[];
  checks: PhotoCheck[];
  skipAfter: number | null;
  sayAsk: string | null;
  sayMissing: string | null;
  ask: SpokenLine;
  missing: SpokenLine | null;
}

/** One kind of work with its actions and every line it speaks, as GET /activities answers it. */
export interface Activity {
  id: string;
  key: string;
  name: string;
  phrase: string;
  /** The sets that hold it; a kind of work in none reaches no board. */
  sets: { id: string; name: string }[];
  sayOpen: string | null;
  sayDone: string | null;
  open: SpokenLine;
  done: SpokenLine;
  actions: ActivityAction[];
  entries: number;
  updatedAt: string;
}

export interface ActivityList {
  rows: Activity[];
  voice: { on: boolean; waiting: number; failed: number };
}

export interface SharedLine extends SpokenLine {
  key: JournalLineKey;
  original: string;
}

export interface ActivityOption {
  id: string;
  key: string;
  name: string;
  phrase: string;
  objects: string[];
}

/** What one board was last sent of kinds of work, as GET /devices/:id/activities answers it. */
export interface BoardActivities {
  rows: { key: string; name: string; phrase: string; actions: ActionKind[] }[];
  sentAt: string | null;
  refusal: string | null;
  /** Objects its model does not know, by their Vietnamese names: the board takes any picture where one was asked for. */
  unknown: string[];
  clips: { held: number; wanted: number } | null;
}

/** The replies of one command set, for the voice page. */
export interface ReplySet {
  id: string;
  name: string;
  lines: (SpokenLine & { commandId: string; command: string; own: boolean })[];
}

/** The query keys every page that shows kinds of work or their lines reads; a change rereads them all. */
export const ACTIVITY_KEYS = {
  all: ["activities"] as const,
  list: ["activities", "list"] as const,
  one: (id: string) => ["activities", "one", id] as const,
  lines: ["activities", "lines"] as const,
  objects: ["activities", "objects"] as const,
  options: ["activities", "options"] as const,
  replies: ["activities", "replies"] as const,
  onBoard: (deviceId: string) => ["activities", "board", deviceId] as const,
};

// A clip takes the container a few seconds to half a minute, so a page with lines still waiting reads again this often.
const kVoicePollMs = 5_000;

/** Whether any of these lines still waits for its clip. */
export function waits(lines: (SpokenLine | null)[]): boolean {
  return lines.some((line) => line !== null && (line.voice.state === "QUEUED" || line.voice.state === "MAKING"));
}

/** Every line of a kind of work, in the order its entry speaks them. */
export function linesOf(activity: Activity): (SpokenLine | null)[] {
  return [activity.open, ...activity.actions.flatMap((action) => [action.ask, action.missing]), activity.done];
}

export function useActivities() {
  return useQuery({
    queryKey: ACTIVITY_KEYS.list,
    queryFn: () => api<ActivityList>("/activities"),
    refetchInterval: (query) => ((query.state.data?.voice.waiting ?? 0) > 0 ? kVoicePollMs : false),
  });
}

export function useActivity(id: string) {
  return useQuery({
    queryKey: ACTIVITY_KEYS.one(id),
    queryFn: () => api<Activity>(`/activities/${id}`),
    refetchInterval: (query) => (query.state.data && waits(linesOf(query.state.data)) ? kVoicePollMs : false),
  });
}

export function useSharedLines(enabled = true) {
  return useQuery({
    queryKey: ACTIVITY_KEYS.lines,
    enabled,
    queryFn: () => api<{ rows: SharedLine[] }>("/activities/lines"),
    select: (held) => held.rows,
    refetchInterval: (query) => (waits(query.state.data?.rows ?? []) ? kVoicePollMs : false),
  });
}

/** What boards answer their commands with, by command set. */
export function useReplies() {
  return useQuery({
    queryKey: ACTIVITY_KEYS.replies,
    queryFn: () => api<{ rows: ReplySet[] }>("/command-sets/replies"),
    select: (held) => held.rows,
    refetchInterval: (query) => (waits((query.state.data?.rows ?? []).flatMap((one) => one.lines)) ? kVoicePollMs : false),
  });
}

/** The kinds of work, short, for a filter, a set's page and putting captures under one; every role reads them. */
export function useActivityOptions(enabled = true) {
  return useQuery({
    queryKey: ACTIVITY_KEYS.options,
    enabled,
    queryFn: () => api<{ rows: ActivityOption[] }>("/activities/options"),
    select: (held) => held.rows,
  });
}

/** An action as people say it: what is done and to what. */
export function useActionWords(): (action: { kind: ActionKind; objects: ActivityObject[] }) => string {
  const t = useTranslations("activities");
  return ({ kind, objects }) =>
    kind === "NOTE" ? t("actionNOTE") : objects.length > 0 ? t("actionPhotoOf", { things: things(objects.map((one) => one.label), t("or")) }) : t("actionPHOTO");
}

function things(names: string[], or: string): string {
  return names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} ${or} ${names[names.length - 1]}`;
}

/** A line the way the api keeps it, for showing what a typed one becomes; activity-lines.ts stays the judge. */
export function spokenLine(text: string): string {
  const spaced = text
    .normalize("NFC")
    .replace(/\s+/gu, " ")
    .replace(/ ?([,.?!])[ ,.?!]*/gu, "$1 ")
    .replace(/^[ ,.?!]+/u, "")
    .trim()
    .replace(/,$/u, ".");
  const closed = spaced === "" || /[.?!]$/u.test(spaced) ? spaced : `${spaced}.`;
  return closed.replace(/(^|[.?!] )(\p{L})/gu, (_, before: string, letter: string) => before + letter.toLocaleUpperCase("vi"));
}

function fill(template: string, words: Record<string, string>): string {
  return spokenLine(template.replace(/\{(\w+)\}/gu, (_, key: string) => words[key] ?? ""));
}

/** What an activity still being typed would say where nobody words a line: the contract's templates, as the api fills them. */
export function templatesOf(phrase: string, actions: { kind: ActionKind; objects: ActivityObject[] }[]) {
  const viec = phrase.trim().toLowerCase() || "việc này";
  const firstPhoto = actions.findIndex((one) => one.kind === "PHOTO");
  return {
    open: fill(JOURNAL_TEMPLATES.open, { viec }),
    done: fill(JOURNAL_TEMPLATES.done, { viec }),
    actions: actions.map((action, at) => {
      const vat = things(action.objects.map((one) => one.label), "hoặc");
      const plain = at === firstPhoto ? JOURNAL_TEMPLATES.askPlain : JOURNAL_TEMPLATES.askMore;
      return {
        ask: action.kind === "NOTE" ? JOURNAL_TEMPLATES.note : vat ? fill(JOURNAL_TEMPLATES.ask, { vat }) : plain,
        missing: action.kind === "PHOTO" && vat ? fill(JOURNAL_TEMPLATES.missing, { vat }) : null,
      };
    }),
  };
}
