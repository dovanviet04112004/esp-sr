import type { SampleStyle } from "@prisma/client";

/** What a work or a session asks each person to read (KEHOACH 10.7). */
export interface ReadPlan {
  phraseIds: string[];
  nearIds: string[];
  styles: SampleStyle[];
  takes: number;
}

/** One reading of a phrase in a style. */
export interface Slot {
  phraseId: string;
  style: SampleStyle;
  take: number;
}

/** Every slot of a plan in reading order, a style at a time: each phrase its takes, then the look-alikes of that style.
 *  The k-th look-alike is read once, in the k-th style round the styles (KEHOACH 10.7). A phrase listed again, as an
 *  enrolment repeats a short set's commands, goes on with the next takes (KEHOACH 10.18). */
export function slotsOf(plan: ReadPlan): Slot[] {
  return plan.styles.flatMap((style, at) => {
    const listed = new Map<string, number>();
    return [
      ...plan.phraseIds.flatMap((phraseId) => {
        const before = listed.get(phraseId) ?? 0;
        listed.set(phraseId, before + 1);
        return Array.from({ length: plan.takes }, (_, k) => ({ phraseId, style, take: before * plan.takes + k + 1 }));
      }),
      ...plan.nearIds.filter((_, k) => k % plan.styles.length === at).map((phraseId) => ({ phraseId, style, take: 1 })),
    ];
  });
}

export function slotKey(slot: Slot): string {
  return `${slot.phraseId}|${slot.style}|${slot.take}`;
}
