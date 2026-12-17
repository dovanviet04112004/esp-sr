import { createHash } from "node:crypto";

import type { ActivityAction } from "@prisma/client";

import type { ActivitySetPayload } from "../../common/generated/activity_set.js";
import type { JournalLineKey } from "../../common/generated/journal.js";
import { QUALITY_REASONS, type QualityReason } from "../captures/dto/capture.dto.js";
import { linesOf, type WholeActivity } from "./activity-lines.js";

/** The checks staff tick for a picture; NOTHING comes with asking for an object at all (KEHOACH 3.22). */
export const PHOTO_CHECKS = ["DARK", "BRIGHT", "BLURRY", "SMALL", "CUT"] as const satisfies readonly QualityReason[];
export type PhotoCheck = (typeof PHOTO_CHECKS)[number];
// These judge the box of the object asked for, so they need one.
const OF_THE_OBJECT: readonly QualityReason[] = ["SMALL", "CUT"];
const KEY_MAX = 32;
const DIGEST_CHARS = 16;

export type BoardSet = Omit<ActivitySetPayload, "version">;

/** What one activity asked when its set went out, for the entries that ran it. */
export interface EntryRule {
  actions: Pick<ActivityAction, "kind" | "objects" | "checks" | "skipAfter">[];
}

/** The id of an activity on boards and in records: its name without marks, as commands are named. */
export function keyOf(name: string): string {
  return name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[đĐ]/gu, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "_")
    .slice(0, KEY_MAX)
    .replace(/^_+|_+$/gu, "");
}

function maskOf(action: { objects: string[]; checks: string[] }): number {
  const asks = action.objects.length > 0;
  const wanted = QUALITY_REASONS.filter((reason) =>
    reason === "NOTHING" ? asks : action.checks.includes(reason) && (asks || !OF_THE_OBJECT.includes(reason)),
  );
  return wanted.reduce((mask, reason) => mask | (1 << QUALITY_REASONS.indexOf(reason)), 0);
}

/** The set as boards take it, a clip id beside every line that has been spoken. */
export function boardSet(
  activities: WholeActivity[],
  labels: ReadonlyMap<string, string>,
  shared: Record<JournalLineKey, string>,
  clips: ReadonlyMap<string, string>,
): BoardSet {
  const names = objectsOf(activities);
  const clipOf = (line: string | null): string | undefined => (line === null ? undefined : clips.get(line));
  return {
    names,
    lines: Object.fromEntries(Object.entries(shared).map(([key, line]) => [key, clipOf(line)])),
    activities: activities.map((one) => {
      const lines = linesOf(one, labels);
      return {
        id: one.key,
        text: one.phrase,
        openClip: clipOf(lines.open),
        doneClip: clipOf(lines.done),
        actions: one.actions.map((action, at) => ({
          kind: action.kind,
          names: action.objects.map((name) => names.indexOf(name)),
          checks: maskOf(action),
          skipAfter: action.skipAfter ?? undefined,
          askClip: clipOf(lines.actions[at].ask),
          missingClip: clipOf(lines.actions[at].missing),
        })),
      };
    }),
  };
}

/** Every class the activities ask for, each once, in the order boards index them. */
export function objectsOf(activities: { actions: { objects: string[] }[] }[]): string[] {
  return [...new Set(activities.flatMap((one) => one.actions.flatMap((action) => action.objects)))];
}

export function ruleOf(activity: WholeActivity): EntryRule {
  return { actions: activity.actions.map(({ kind, objects, checks, skipAfter }) => ({ kind, objects, checks, skipAfter })) };
}

/** A mark of a whole set, clips included, that tells one sent from the one it would be now. */
export function digestOf(set: BoardSet): string {
  return createHash("sha256").update(JSON.stringify(set)).digest("hex").slice(0, DIGEST_CHARS);
}
