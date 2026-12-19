import type { Activity, ActivityAction } from "@prisma/client";

import { JOURNAL_LINES, JOURNAL_TEMPLATES, RESPONSES, type JournalLineKey } from "../../common/generated/journal.js";
import type { PrismaService } from "../../database/prisma.service.js";
import type { ReleaseContents } from "../releases/release-image.js";

/** An activity as its lines and rules are read: its actions in order. */
export type WholeActivity = Activity & { actions: ActivityAction[] };
type Reader = Pick<PrismaService, "activity" | "journalLine" | "detectLabel" | "commandSetItem" | "release" | "visionSwitch">;

/** What a vision switch asks of one picture: objects the new model knows, and its own lines when they change, null for the
 *  template's (KEHOACH 10.10). */
export interface SwitchPick {
  activityId: string;
  position: number;
  objects: string[];
  sayAsk?: string | null;
  sayMissing?: string | null;
}

// What the voice reads and the asr service can compare word for word: letters, spaces and , . ? ! alone.
const SPEAKABLE = /^[\p{L}\p{M}\s,.?!]*\p{L}[\p{L}\p{M}\s,.?!]*$/u;
// At most 8 s of speech at ~0.3 s a syllable, so a clip stays under journal.yaml's max_bytes.
const SYLLABLES_MAX = 24;

/** The lines one activity speaks, in the order a journal entry needs them; missing is null where no object is asked for. */
export interface ActivityLines {
  open: string;
  done: string;
  actions: { ask: string; missing: string | null }[];
}

/** A line in the one form it is kept, spoken and compared in: NFC, single spaces, marks against the word before them,
 *  a capital opening each sentence and a mark closing the last (KEHOACH 10.17). */
export function spokenLine(text: string): string {
  const spaced = text
    .normalize("NFC")
    .replace(/\s+/gu, " ")
    .replace(/ ?([,.?!])[ ,.?!]*/gu, "$1 ")
    .replace(/^[ ,.?!]+/u, "")
    .trim()
    .replace(/,$/u, ".");
  const closed = /[.?!]$/u.test(spaced) ? spaced : `${spaced}.`;
  return closed.replace(/(^|[.?!] )(\p{L})/gu, (_, before: string, letter: string) => before + letter.toLocaleUpperCase("vi"));
}

/** Why the voice could not read a line right, as an error code; null for a line it can. */
export function lineFault(line: string): "LINE_CHARS" | "LINE_LONG" | null {
  if (!SPEAKABLE.test(line)) {
    return "LINE_CHARS";
  }
  return line.split(" ").length > SYLLABLES_MAX ? "LINE_LONG" : null;
}

function fill(template: string, words: Record<string, string>): string {
  return spokenLine(template.replace(/\{(\w+)\}/gu, (_, key: string) => words[key] ?? ""));
}

// Any one of a picture's objects will do, so they are read as a choice.
function things(names: string[]): string {
  return names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} hoặc ${names[names.length - 1]}`;
}

/** Every line of one activity: the words staff wrote, else the contract's template. */
export function linesOf(activity: WholeActivity, labels: ReadonlyMap<string, string>): ActivityLines {
  const viec = activity.phrase;
  const firstPhoto = activity.actions.findIndex((one) => one.kind === "PHOTO");
  return {
    open: activity.sayOpen ?? fill(JOURNAL_TEMPLATES.open, { viec }),
    done: activity.sayDone ?? fill(JOURNAL_TEMPLATES.done, { viec }),
    actions: activity.actions.map((action, at) => {
      if (action.kind === "NOTE") {
        return { ask: action.sayAsk ?? JOURNAL_TEMPLATES.note, missing: null };
      }
      const vat = things(action.objects.map((name) => labels.get(name) ?? name));
      const plain = at === firstPhoto ? JOURNAL_TEMPLATES.askPlain : JOURNAL_TEMPLATES.askMore;
      return {
        ask: action.sayAsk ?? (vat ? fill(JOURNAL_TEMPLATES.ask, { vat }) : plain),
        missing: vat ? (action.sayMissing ?? fill(JOURNAL_TEMPLATES.missing, { vat })) : null,
      };
    }),
  };
}

/** Every shared line as it stands: the words staff wrote, else responses/vi.json's. */
export async function sharedLines(db: Reader): Promise<Record<JournalLineKey, string>> {
  const worded = await db.journalLine.findMany();
  const held = new Map(worded.map((one) => [one.key, one.text]));
  return Object.fromEntries(Object.entries(JOURNAL_LINES).map(([key, text]) => [key, held.get(key) ?? text])) as Record<JournalLineKey, string>;
}

/** The Vietnamese name of every class that has one. */
export async function classLabels(db: Reader): Promise<Map<string, string>> {
  const rows = await db.detectLabel.findMany({ select: { name: true, label: true } });
  return new Map(rows.map((one) => [one.name, one.label]));
}

/** The classes each released vision image knows, by the version a board reports (KEHOACH 3.18). */
export async function visionClasses(db: Reader): Promise<Map<string, Set<string>>> {
  const releases = await db.release.findMany({ where: { kind: "VISION" }, select: { version: true, contents: true } });
  return new Map(releases.map((one) => [one.version, new Set((one.contents as unknown as ReleaseContents).vision?.classes ?? [])]));
}

const WHOLE = { actions: { orderBy: { position: "asc" } } } as const;

/** The kinds of work of one command set, or of every set when none is named, oldest first. */
export function activitiesIn(db: Reader, setId?: string): Promise<WholeActivity[]> {
  return db.activity.findMany({ where: { sets: { some: setId ? { setId } : {} } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], include: WHOLE });
}

/** What a board says once it has done a command: the words staff wrote, else those its response id stands for; null for a
 *  command answered with a tone. */
export function replyOf(item: { reply: string | null; response: string | null }): string | null {
  const canned = item.response === null ? undefined : RESPONSES[item.response];
  return item.reply ?? (canned === undefined ? null : spokenLine(canned));
}

/** A picture once its switch ends: only the objects the new model knows, and the lines its pick changes. */
export function pickedAction<A extends Pick<ActivityAction, "objects" | "sayAsk" | "sayMissing">>(action: A, pick: SwitchPick, known: ReadonlySet<string>): A {
  return {
    ...action,
    objects: action.objects.filter((name) => known.has(name)),
    sayAsk: pick.sayAsk === undefined ? action.sayAsk : pick.sayAsk,
    sayMissing: pick.sayMissing === undefined ? action.sayMissing : pick.sayMissing,
  };
}

/** The lines the running vision switches will need at their last step, read while the image goes to the board (KEHOACH 10.10). */
export async function linesAhead(db: Reader): Promise<string[]> {
  const running = await db.visionSwitch.findMany({ where: { step: { in: ["SET", "OTA", "PRUNE"] }, targetId: null }, select: { picks: true, release: { select: { contents: true } } } });
  if (running.length === 0) {
    return [];
  }
  const [activities, labels] = [new Map((await activitiesIn(db)).map((one) => [one.id, one])), await classLabels(db)];
  const lines = running.flatMap(({ picks, release }) => {
    const known = new Set((release.contents as unknown as ReleaseContents).vision?.classes ?? []);
    return (picks as unknown as SwitchPick[]).flatMap((pick) => {
      const activity = activities.get(pick.activityId);
      const at = activity?.actions.findIndex((one) => one.position === pick.position) ?? -1;
      if (!activity || at < 0) {
        return [];
      }
      const actions = activity.actions.map((action, index) => (index === at ? pickedAction(action, pick, known) : action));
      const said = linesOf({ ...activity, actions }, labels).actions[at];
      return said ? [said.ask, said.missing] : [];
    });
  });
  return [...new Set(lines.filter((line): line is string => line !== null))];
}

/** Every line some command set's board speaks, each once: those of its kinds of work, the shared ones, its commands'
 *  replies (KEHOACH 10.17). */
export async function wantedLines(db: Reader): Promise<string[]> {
  const [activities, items] = [await activitiesIn(db), await db.commandSetItem.findMany({ select: { reply: true, response: true } })];
  const [labels, shared] = [await classLabels(db), await sharedLines(db)];
  const own = activities.flatMap((one) => {
    const lines = linesOf(one, labels);
    return [lines.open, ...lines.actions.flatMap((action) => [action.ask, action.missing]), lines.done];
  });
  const all = [...own, ...(activities.length > 0 ? Object.values(shared) : []), ...items.map(replyOf)];
  return [...new Set(all.filter((line): line is string => line !== null))];
}
