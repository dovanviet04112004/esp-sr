import type { EntryState, Prisma } from "@prisma/client";

import type { EntryPayload } from "../../common/generated/entry.js";
import { ruleOf, type EntryRule } from "../activities/activity-set.js";
import type { EntryActionView } from "./dto/capture.dto.js";

/** The board's run a guided entry began in, and the owner and time of the record that names it. */
export interface EntrySource {
  deviceId: string;
  boot: bigint;
  ownerId: string | null;
  at: Date;
}

const NO_RULE: EntryRule = { actions: [] };

/** An activity_set's names and rules as ActivitySend keeps them, by the activity's key. */
export type SentRules = Record<string, { name: string; rule: EntryRule }>;

// The rules that version sent, whatever staff changed since; a send the server no longer has falls back to the activity.
async function ranBy(tx: Prisma.TransactionClient, deviceId: string, entry: EntryPayload): Promise<{ name: string; rule: EntryRule; activityId: string | null }> {
  const [sent, activity] = [
    await tx.activitySend.findUnique({ where: { deviceId_version: { deviceId, version: entry.version } }, select: { rules: true } }),
    await tx.activity.findUnique({ where: { key: entry.activityId }, include: { actions: { orderBy: { position: "asc" } } } }),
  ];
  const held = (sent?.rules as unknown as SentRules | undefined)?.[entry.activityId];
  const now = activity && { name: activity.name, rule: ruleOf(activity) };
  return { ...(held ?? now ?? { name: entry.activityId, rule: NO_RULE }), activityId: activity?.id ?? null };
}

/** The entry a record belongs to, made by whichever of its records comes first and closed by the one that says how it
 *  ended; a record that comes after it, late from the card, never opens it again (KEHOACH 10.17). */
export async function entryOf(tx: Prisma.TransactionClient, source: EntrySource, entry: EntryPayload): Promise<string> {
  const key = { deviceId: source.deviceId, boot: source.boot, startedMs: BigInt(entry.startedMs) };
  const ended: { state?: EntryState } = entry.end ? { state: entry.end } : {};
  const held = await tx.journalEntry.findUnique({ where: { deviceId_boot_startedMs: key }, select: { id: true } });
  if (held) {
    if (entry.end) {
      await tx.journalEntry.update({ where: { id: held.id }, data: ended });
    }
    return held.id;
  }
  const { name, rule, activityId } = await ranBy(tx, source.deviceId, entry);
  const made = await tx.journalEntry.create({
    data: {
      ...key,
      version: entry.version,
      activityId,
      key: entry.activityId,
      name,
      rule: rule as unknown as Prisma.InputJsonObject,
      ...ended,
      startedAt: source.at,
      ownerId: source.ownerId,
    },
    select: { id: true },
  });
  return made.id;
}

/** What a capture of a guided entry says of the action it answers. */
export interface EntryTry {
  step: number | null;
  noteBytes: number;
  qualityOk: boolean | null;
}

/** The actions an entry went through and which of them its captures answer: a picture the board let pass, or a spoken note.
 *  In one a person put under another kind of work no board judged by this rule, so a picture of the object is enough. */
export function answersOf(entry: { rule: Prisma.JsonValue; assignedById: string | null }, tries: EntryTry[]): EntryActionView[] {
  const byHand = entry.assignedById !== null;
  return (entry.rule as unknown as EntryRule).actions.map((action, at) => {
    const tried = tries.filter((one) => one.step === at || (byHand && action.kind === "NOTE" && one.noteBytes > 0));
    const ok = tried.some((one) => byHand || action.kind === "NOTE" || one.qualityOk !== false);
    return { kind: action.kind, objects: action.objects, ok, tries: tried.length };
  });
}

/** Put a board's entries where their first capture stands in the list, after a capture of theirs came or was dated anew. */
export async function placeEntries(tx: Pick<Prisma.TransactionClient, "$executeRaw">, deviceId: string): Promise<void> {
  await tx.$executeRaw`
    UPDATE "JournalEntry" e SET "startedAt" = f."at"
      FROM (SELECT c."entryId", min(c."listedAt") AS "at" FROM "Capture" c
             WHERE c."deviceId" = ${deviceId} AND c."entryId" IS NOT NULL GROUP BY c."entryId") f
     WHERE e."id" = f."entryId" AND e."startedAt" <> f."at"`;
}
