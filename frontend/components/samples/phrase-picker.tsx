"use client";

import { Button, Checkbox, cn } from "@cloudflare/kumo";
import { CaretDownIcon, CheckIcon, PlusIcon } from "@phosphor-icons/react";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { PhraseDialog, type PhraseTask } from "@/components/samples/phrase-dialog";
import type { PhraseChoice, PhraseChoices } from "@/components/samples/shared";
import { StatePill } from "@/components/ui/pill";

const kPreviewed = 4;

type Phrase = Pick<PhraseChoice, "id" | "text">;

/** What somebody picked, the way they picked it. A phrase two sets share is recorded once, and each set still shows only
 *  what was done to it. */
export interface Picks {
  wakes: ReadonlySet<string>;
  sets: ReadonlySet<string>;
  /** Phrases left out of the sets taken. */
  left: ReadonlySet<string>;
  /** Phrases taken one by one. */
  alone: ReadonlySet<string>;
}

const NONE: ReadonlySet<string> = new Set();

/** What to record when nobody has said: the sets the chosen boards listen by, and the wake words that have look-alikes. */
export function usualPicks(choices: PhraseChoices, inUse: ReadonlySet<string>): Picks {
  const wakes = choices.wakes.filter((one) => one.near > 0).map((one) => one.id);
  return { wakes: new Set(wakes), sets: new Set(choices.sets.filter((set) => inUse.has(set.id)).map((set) => set.id)), left: NONE, alone: NONE };
}

/** These phrases alone. */
export function picksOf(phrases: Phrase[]): Picks {
  return { wakes: NONE, sets: NONE, left: NONE, alone: new Set(phrases.map((one) => one.id)) };
}

function taken(choices: PhraseChoices, picks: Picks): string[] {
  return choices.sets.filter((set) => picks.sets.has(set.id)).flatMap((set) => set.phrases.map((one) => one.id));
}

/** The phrases the picks come to, each once. */
export function chosenPhrases(choices: PhraseChoices, picks: Picks): Set<string> {
  return new Set([...picks.wakes, ...taken(choices, picks).filter((id) => !picks.left.has(id)), ...picks.alone]);
}

function put(from: ReadonlySet<string>, ids: string[], on: boolean): ReadonlySet<string> {
  const next = new Set(from);
  ids.forEach((id) => (on ? next.add(id) : next.delete(id)));
  return next;
}

// Phrases ticked on their own page on the way to Giao thu; a fresh load starts without any.
let handed: Phrase[] | null = null;

/** Keep the phrases somebody ticked for the Giao thu page they are sent to. */
export function handPhrases(phrases: Phrase[]): void {
  handed = phrases;
}

/** The phrases handed over, once: opened again later, Giao thu starts from its usual choice. */
export function handedPhrases(): Phrase[] | null {
  const phrases = handed;
  handed = null;
  return phrases;
}

/** A phrase as a button that is on or off, the count of samples kept beside it. */
function Chip({ phrase, on, onToggle }: { phrase: Phrase; on: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onToggle}
      className={cn(
        "inline-flex min-h-9 items-center gap-1.5 rounded-full px-3 text-sm pointer-coarse:min-h-11",
        on ? "bg-kumo-tint font-medium text-kumo-default ring-2 ring-kumo-brand" : "text-kumo-subtle ring-1 ring-kumo-line hover:bg-kumo-tint",
      )}
    >
      {on ? <CheckIcon size={14} weight="bold" aria-hidden /> : null}
      {phrase.text}
    </button>
  );
}

/** Thu câu nào: the wake words one by one, then every set, whole or opened to leave phrases out, then the phrases brought
 *  here that no set has (KEHOACH 10.7). */
export function PhrasePicker({
  choices,
  inUse,
  brought,
  picks,
  onChange,
}: {
  choices: PhraseChoices;
  /** The sets the chosen boards listen by, marked so. */
  inUse: ReadonlySet<string>;
  /** Phrases handed over from their own page. */
  brought: Phrase[];
  picks: Picks;
  onChange: (next: Picks) => void;
}) {
  const t = useTranslations("give");
  const [open, setOpen] = useState<string | null>(null);
  const [task, setTask] = useState<PhraseTask | null>(null);
  const chosen = chosenPhrases(choices, picks);
  const inSets = new Set(choices.sets.flatMap((set) => set.phrases.map((one) => one.id)));
  const loose = brought.filter((one) => !inSets.has(one.id));
  const toggle = (id: string) => {
    const on = !chosen.has(id);
    const bySet = taken(choices, picks).includes(id);
    onChange({ ...picks, left: bySet ? put(picks.left, [id], !on) : picks.left, alone: put(picks.alone, [id], on && !bySet) });
  };
  return (
    <div className="flex flex-col gap-5">
      <section className="flex flex-col gap-1">
        <div className="flex items-center justify-between gap-3">
          <h3 className="m-0 font-medium">{t("wakeWords")}</h3>
          <Button variant="ghost" size="sm" icon={PlusIcon} onClick={() => setTask({ add: "WAKE" })}>
            {t("addWake")}
          </Button>
        </div>
        {choices.wakes.length === 0 ? (
          <p className="m-0 text-sm text-kumo-subtle">{t("wakeNone")}</p>
        ) : (
          <ul className="m-0 flex list-none flex-col divide-y divide-kumo-hairline p-0">
            {choices.wakes.map((one) => (
              <li key={one.id} className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 py-1.5">
                <Checkbox label={one.text} checked={picks.wakes.has(one.id)} onCheckedChange={(on) => onChange({ ...picks, wakes: put(picks.wakes, [one.id], on) })} />
                <span className={cn("text-sm", one.near === 0 ? "text-kumo-warning" : "text-kumo-subtle")}>{t("nearCount", { count: one.near })}</span>
                <Button variant="ghost" size="sm" icon={PlusIcon} className="ms-auto max-sm:hidden" onClick={() => setTask({ add: "WAKE_NEAR", wake: one })}>
                  {t("addNear")}
                </Button>
                <Button variant="ghost" size="sm" shape="square" icon={PlusIcon} className="ms-auto sm:hidden" aria-label={t("addNear")} onClick={() => setTask({ add: "WAKE_NEAR", wake: one })} />
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="flex flex-col gap-1">
        <h3 className="m-0 font-medium">{t("sets")}</h3>
        {choices.sets.length === 0 ? (
          <p className="m-0 text-sm text-kumo-subtle">{t("setsNone")}</p>
        ) : (
          <ul className="m-0 flex list-none flex-col divide-y divide-kumo-hairline p-0">
            {choices.sets.map((set) => {
              const ids = set.phrases.map((one) => one.id);
              const ticked = picks.sets.has(set.id);
              const on = ids.filter((id) => (ticked ? !picks.left.has(id) : picks.alone.has(id))).length;
              const full = on > 0 && on === ids.length;
              const part = on > 0 && !full;
              const shown = open === set.id;
              return (
                <li key={set.id} className="flex flex-col">
                  <div className="flex min-h-14 items-center gap-3">
                    <Checkbox
                      aria-label={t("pickSet", { name: set.name })}
                      checked={full}
                      indeterminate={part}
                      disabled={ids.length === 0}
                      onCheckedChange={() => onChange({ ...picks, sets: put(picks.sets, [set.id], !full), left: put(picks.left, ids, false), alone: put(picks.alone, ids, false) })}
                    />
                    <button type="button" aria-expanded={shown} className="flex min-w-0 flex-1 items-center gap-3 py-2 text-start" onClick={() => setOpen(shown ? null : set.id)}>
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="font-medium">{set.name}</span>
                          {inUse.has(set.id) ? <StatePill>{t("setInUse")}</StatePill> : null}
                        </span>
                        <span className="truncate text-sm text-kumo-subtle">
                          {set.phrases.slice(0, kPreviewed).map((one) => one.text).join(", ")}
                          {set.phrases.length > kPreviewed ? ", …" : ""}
                        </span>
                      </span>
                      <span className="shrink-0 text-sm text-kumo-subtle tabular-nums">{part ? t("setPicked", { on, all: ids.length }) : t("setSize", { count: ids.length })}</span>
                      <CaretDownIcon size={16} className={cn("shrink-0 text-kumo-subtle transition-transform", shown && "rotate-180")} aria-hidden />
                    </button>
                  </div>
                  {shown ? (
                    <div className="flex flex-wrap gap-2 pb-4 sm:ps-7">
                      {set.phrases.map((one) => (
                        <Chip key={one.id} phrase={one} on={chosen.has(one.id)} onToggle={() => toggle(one.id)} />
                      ))}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>
      {loose.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h3 className="m-0 font-medium">{t("loose")}</h3>
          <div className="flex flex-wrap gap-2">
            {loose.map((one) => (
              <Chip key={one.id} phrase={one} on={chosen.has(one.id)} onToggle={() => toggle(one.id)} />
            ))}
          </div>
        </section>
      ) : null}
      {task ? <PhraseDialog task={task} onClose={() => setTask(null)} /> : null}
    </div>
  );
}
