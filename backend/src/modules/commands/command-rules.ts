import type { CommandItemDto } from "./dto/command-set.dto.js";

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

/** The version a board is sent: the Unix second of the send, past the one it holds, so a resend is always new to it. */
export function nextVersion(nowMs: number, held: number | null, ceiling: number): number {
  return Math.min(Math.max(Math.floor(nowMs / 1000), (held ?? 0) + 1, 1), ceiling);
}
