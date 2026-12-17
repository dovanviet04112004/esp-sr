import type { CommandSetKind } from "@prisma/client";

import type { Feature } from "../../common/generated/features.js";
import type { HeartbeatPayload } from "../../common/generated/heartbeat.js";
import type { CommandItemDto } from "./dto/command-set.dto.js";

const GUIDES: Feature = "activities";

/** A line as the board compares lines: NFC, case folded, runs of space as one; a tone mark still tells lines apart. */
export function normalised(line: string): string {
  return line.normalize("NFC").toLowerCase().split(/\s+/u).filter(Boolean).join(" ");
}

/** The field paths of every command that shares its id, or its normalised line, with another; the board rejects ties forever. */
export function repeatedFields(commands: Pick<CommandItemDto, "id" | "text">[]): string[] {
  const fields: string[] = [];
  for (const [field, key] of [
    ["id", (one: Pick<CommandItemDto, "id">) => one.id],
    ["text", (one: Pick<CommandItemDto, "text">) => normalised(one.text)],
  ] as const) {
    const owners = new Map<string, number[]>();
    commands.forEach((one, at) => owners.set(key(one), [...(owners.get(key(one)) ?? []), at]));
    for (const ats of owners.values()) {
      if (ats.length > 1) {
        fields.push(...ats.map((at) => `commands.${at}.${field}`));
      }
    }
  }
  return fields;
}

/** Whether a board lacks its set's latest edit, or the set's kinds of work since its firmware learned to guide one. */
export function lacks(
  board: { commandsSentAt: Date | null; activitiesVersion: number | null; features: readonly string[] },
  set: { updatedAt: Date; _count: { activities: number } },
): boolean {
  const unguided = set._count.activities > 0 && board.activitiesVersion === null && board.features.includes(GUIDES);
  return board.commandsSentAt === null || board.commandsSentAt < set.updatedAt || unguided;
}

export const SET_STATES = ["NONE", "BEHIND", "VOICING", "SENT", "RUNNING", "REFUSED"] as const;
export type SetState = (typeof SET_STATES)[number];

/** Where a board stands with the set it was last sent (KEHOACH 10.17): one held until its last line is spoken, one it
 *  refused, one edited since, one on its way, or one its heartbeat says it uses; firmware that reports no version stays
 *  at SENT. */
export function setStateOf(
  board: {
    commandsSentAt: Date | null;
    commandsVersion: number | null;
    commandsRefusal: string | null;
    activitiesVersion: number | null;
    activitiesRefusal: string | null;
    setQueuedAt: Date | null;
    features: readonly string[];
  },
  set: { kind: CommandSetKind; updatedAt: Date; _count: { activities: number } } | null,
  heartbeat: Pick<HeartbeatPayload, "commandsVersion" | "activitiesVersion"> | null,
): SetState {
  if (!set) {
    return "NONE";
  }
  if (board.setQueuedAt) {
    return "VOICING";
  }
  if (board.commandsRefusal ?? board.activitiesRefusal) {
    return "REFUSED";
  }
  if (lacks(board, set)) {
    return "BEHIND";
  }
  // Commands run only once the board has also let go of the kinds of work it held.
  const works = board.activitiesVersion === null || heartbeat?.activitiesVersion === board.activitiesVersion;
  const commands = set.kind === "ACTIVITIES" || heartbeat?.commandsVersion === board.commandsVersion;
  return works && commands ? "RUNNING" : "SENT";
}

/** The version a board is sent: the Unix second of the send, past the one it holds, so a resend is always new to it. */
export function nextVersion(nowMs: number, held: number | null, ceiling: number): number {
  return Math.min(Math.max(Math.floor(nowMs / 1000), (held ?? 0) + 1, 1), ceiling);
}
