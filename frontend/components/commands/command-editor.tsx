"use client";

import { Button, Input } from "@cloudflare/kumo";
import { CaretDownIcon, CaretUpIcon, PlusIcon, TrashIcon } from "@phosphor-icons/react";
import { useTranslations } from "next-intl";
import { useId, useState, type ComponentProps } from "react";

import { spokenLine, type ActionKind, type SpokenLine } from "@/components/activities/shared";
import { VoicePlay } from "@/components/activities/voice-state";
import { soundsLike } from "@/lib/alike";
import { cn } from "@/lib/cn";
import { commandSetSchema } from "@/lib/generated/command_set";
import { RESPONSES } from "@/lib/generated/journal";
import type { CommandSetKind, SetState } from "@/lib/socket";

/** One command of a set, as the api holds it (contracts/schema/command_set.schema.json). */
export interface CommandLine {
  id: string;
  text: string;
  response: string | null;
  /** What the board says once it has done it, in the words typed here; empty leaves what response stands for, or a tone. */
  reply: string;
}

export interface CommandSetRow {
  id: string;
  name: string;
  kind: CommandSetKind;
  note: string | null;
  commandCount: number;
  activityCount: number;
  deviceCount: number;
  behindCount: number;
  updatedAt: string;
}

/** A row of the list, with enough of the set to tell it by. */
export interface CommandSetListRow extends CommandSetRow {
  phrases: string[];
  boards: { deviceId: string; name: string | null }[];
}

export interface CommandSetDetail extends CommandSetRow {
  commands: { id: string; text: string; response: string | null; reply: SpokenLine | null; ownReply: boolean }[];
  activities: { id: string; key: string; name: string; phrase: string; actions: ActionKind[] }[];
  devices: {
    deviceId: string;
    name: string | null;
    online: boolean;
    state: SetState;
    clips: { held: number; wanted: number } | null;
    commandsRefusal: string | null;
  }[];
}

/** A line being edited, with a key that survives a row being dropped. */
export interface EditedLine extends CommandLine {
  key: string;
  /** Its id still follows its words; one the api holds stays, as boards and the journal know it by that id. */
  auto: boolean;
  /** The reply as it was read aloud, for as long as its words stay the same. */
  spoken: SpokenLine | null;
}

type Faults = Record<number, Partial<Record<"id" | "text" | "reply", string>>>;

const LINE = commandSetSchema.shape.commands.element.shape;
const ID_MAX = LINE.id.maxLength ?? undefined;
const TEXT_MAX = LINE.text.maxLength ?? undefined;
const REPLY_MAX = 160;

let made = 0;

/** A command's id from its words: no marks, no capitals, runs of anything else as one underscore (KEHOACH 10.12). */
export function idOf(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[đĐ]/gu, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "_")
    .replace(/^_+|_+$/gu, "")
    .slice(0, ID_MAX);
}

// The same words on two lines are a fault of the words; the ids still have to differ for the row to be told apart.
function freeId(text: string, others: CommandLine[]): string {
  const base = idOf(text);
  const taken = new Set(others.map((one) => one.id));
  let id = base;
  for (let at = 2; id !== "" && taken.has(id); at += 1) {
    id = `${base.slice(0, (ID_MAX ?? base.length) - String(at).length - 1)}_${at}`;
  }
  return id;
}

function fresh(): EditedLine {
  return { key: `line-${(made += 1)}`, id: "", text: "", response: null, reply: "", auto: true, spoken: null };
}

/** A set's commands as the editor holds them: the reply is shown in words wherever they came from. */
export function linesOf(set: CommandSetDetail): EditedLine[] {
  return set.commands.map(({ id, text, response, reply }) => ({ ...fresh(), id, text, response, reply: reply?.text ?? "", auto: false, spoken: reply }));
}

export function sendable(lines: Pick<EditedLine, "id" | "text" | "response" | "reply">[]): { id: string; text: string; response?: string; reply?: string }[] {
  return lines.map(({ id, text, response, reply }) => {
    const said = reply.trim();
    // Words that are still those of the canned reply stay the contract's, so one edit there reaches every set.
    const canned = response !== null && spokenLine(RESPONSES[response] ?? "") === said;
    return { id: id.trim(), text: text.trim(), ...(said === "" ? {} : canned ? { response } : { reply: said }) };
  });
}

// A line as the board compares lines, spelled as the api's command-rules.ts spells it; the api stays the judge.
function normalised(line: string): string {
  return line.normalize("NFC").toLowerCase().split(/\s+/u).filter(Boolean).join(" ");
}

type SayHere = (key: "repeatedIdAt" | "repeatedTextAt" | "badField", values?: { text: string }) => string;

/** What is wrong with the lines as they stand, found while typing so nothing waits for Save (KEHOACH 10.6): a phrase or an
 *  id another row already holds, and an id off its pattern. */
export function faultsIn(lines: CommandLine[], say: SayHere): Faults {
  const faults: Faults = {};
  const note = (at: number, field: "id" | "text", message: string) => {
    faults[at] = { ...faults[at], [field]: message };
  };
  const ids = lines.map((one) => one.id.trim());
  const texts = lines.map((one) => normalised(one.text));
  lines.forEach((line, at) => {
    const sameId = ids[at] ? ids.findIndex((one, other) => other !== at && one === ids[at]) : -1;
    const sameText = texts[at] ? texts.findIndex((one, other) => other !== at && one === texts[at]) : -1;
    if (ids[at] && !LINE.id.safeParse(ids[at]).success) {
      note(at, "id", say("badField"));
    } else if (sameId >= 0) {
      note(at, "id", say("repeatedIdAt", { text: lines[sameId]?.text ?? "" }));
    }
    if (sameText >= 0) {
      note(at, "text", say("repeatedTextAt"));
    }
  });
  return faults;
}

/** The line each one sounds close to, by its place in the set; a line repeated outright is a fault, not here. */
function alikeIn(lines: CommandLine[]): (number | null)[] {
  return lines.map((line, at) => {
    const near = lines.findIndex((one, other) => other !== at && normalised(one.text) !== normalised(line.text) && soundsLike(one.text, line.text));
    return near < 0 ? null : near;
  });
}

/** Whether every line has the id and the words a command needs. */
export function complete(lines: CommandLine[]): boolean {
  return lines.every((one) => one.id.trim() !== "" && one.text.trim() !== "");
}

/** Which line and field each path of an api refusal names, such as commands.3.text. */
export function faultsOf(code: string, fields: string[], say: (key: "repeatedId" | "repeatedText" | "badField" | "badReply") => string): Faults {
  const faults: Faults = {};
  for (const path of fields) {
    const [, at, field] = path.match(/^commands\.(\d+)\.(id|text|reply)$/) ?? [];
    if (at === undefined || field === undefined) {
      continue;
    }
    const message = code === "COMMAND_REPEATED" ? say(field === "id" ? "repeatedId" : "repeatedText") : say(field === "reply" ? "badReply" : "badField");
    faults[Number(at)] = { ...faults[Number(at)], [field]: message };
  }
  return faults;
}

/** One field of a row: named for assistive tech though the grid shows no label, its fault spelled under it.
 *  Kumo's own `error` gives an unlabelled input an empty aria-labelledby, which takes its name away.
 */
function Cell({ label, fault, warning, ...input }: { label: string; fault?: string; warning?: string } & ComponentProps<typeof Input>) {
  const id = useId();
  const told = fault ?? warning;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-xs text-kumo-subtle sm:hidden">{label}</span>
      <Input aria-label={label} aria-invalid={fault ? true : undefined} aria-describedby={told ? id : undefined} variant={fault ? "error" : "default"} {...input} />
      {told ? (
        <p id={id} className={cn("m-0 text-sm text-pretty", fault ? "text-kumo-danger" : "text-kumo-warning")}>
          {told}
        </p>
      ) : null}
    </div>
  );
}

/** The commands of a set as rows to edit in place: what people say, what the board answers and how that sounds (KEHOACH
 *  10.12). The ids stay out of sight until asked for. On a phone a row is one line until tapped open, so a set of fifty
 *  commands is not ten screens long; a row with a fault stays open. */
export function CommandEditor({
  lines,
  onChange,
  faults,
  ids,
  disabled,
}: {
  lines: EditedLine[];
  onChange: (next: EditedLine[]) => void;
  faults: Faults;
  /** Shows each command's id, which the board reports when it hears the command. */
  ids: boolean;
  disabled?: boolean;
}) {
  const t = useTranslations("commands");
  const [open, setOpen] = useState<string | null>(null);
  const edit = (at: number, patch: Partial<EditedLine>) => onChange(lines.map((one, i) => (i === at ? { ...one, ...patch } : one)));
  const say = (at: number, text: string) => {
    const follows = lines[at]?.auto ? { id: freeId(text, lines.filter((_, i) => i !== at)) } : {};
    edit(at, { text, ...follows });
  };
  const alike = alikeIn(lines);
  const fields = cn("grid min-w-0 flex-1 items-start gap-2", ids ? "sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_10rem]" : "sm:grid-cols-2");
  return (
    <div className="flex flex-col gap-3">
      <div aria-hidden className="hidden items-center gap-2 text-sm text-kumo-subtle sm:flex">
        <div className={fields}>
          <span>{t("text")}</span>
          <span>{t("reply")}</span>
          {ids ? <span>{t("id")}</span> : null}
        </div>
        <span className="w-20 shrink-0" />
      </div>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {lines.map((line, at) => {
          const fault = faults[at];
          const shown = open === line.key || line.text.trim() === "" || Boolean(fault?.id ?? fault?.text ?? fault?.reply);
          // The clip is of the words the api holds: typed over, there is nothing to hear yet.
          const voice = line.spoken?.text === line.reply.trim() ? line.spoken.voice : undefined;
          return (
            <li key={line.key} className="flex flex-col max-sm:border-b max-sm:border-kumo-hairline max-sm:pb-2 max-sm:last:border-0">
              <button
                type="button"
                className={cn("flex min-h-12 w-full items-center gap-3 text-start sm:hidden", shown && "hidden")}
                onClick={() => setOpen(line.key)}
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-medium">{line.text}</span>
                  <span className="truncate text-sm text-kumo-subtle">{line.reply || t("replyTone")}</span>
                </span>
                <CaretDownIcon size={16} className="shrink-0 text-kumo-subtle" aria-hidden />
              </button>
              <div className={cn("flex items-start gap-2", !shown && "hidden sm:flex")}>
                <div className={fields}>
                  <Cell
                    label={t("text")}
                    fault={fault?.text ?? fault?.id}
                    warning={alike[at] === null ? undefined : t("alikeAt", { text: lines[alike[at]]?.text ?? "" })}
                    placeholder={t("textHint")}
                    className="w-full"
                    maxLength={TEXT_MAX}
                    value={line.text}
                    disabled={disabled}
                    onChange={(e) => say(at, e.target.value)}
                  />
                  <Cell
                    label={t("reply")}
                    fault={fault?.reply}
                    placeholder={t("replyTone")}
                    className="w-full"
                    maxLength={REPLY_MAX}
                    value={line.reply}
                    disabled={disabled}
                    onChange={(e) => edit(at, { reply: e.target.value })}
                  />
                  {ids ? (
                    <Cell
                      label={t("id")}
                      fault={fault?.id}
                      placeholder={t("idHint")}
                      className="w-full font-mono"
                      maxLength={ID_MAX}
                      value={line.id}
                      disabled={disabled}
                      onChange={(e) => edit(at, { id: e.target.value.toLowerCase(), auto: false })}
                    />
                  ) : null}
                </div>
                <div className="flex shrink-0 items-center justify-end gap-1 max-sm:flex-col sm:h-9 sm:w-20">
                  {voice ? <VoicePlay voice={voice} text={line.reply} /> : null}
                  <Button
                    variant="ghost"
                    shape="square"
                    size="sm"
                    icon={TrashIcon}
                    aria-label={t("remove", { text: line.text })}
                    disabled={disabled || lines.length === 1}
                    onClick={() => onChange(lines.filter((_, i) => i !== at))}
                  />
                  {open === line.key ? (
                    <Button variant="ghost" shape="square" size="sm" icon={CaretUpIcon} aria-label={t("fold")} className="sm:hidden" onClick={() => setOpen(null)} />
                  ) : null}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      <Button
        variant="secondary"
        icon={PlusIcon}
        className="self-start"
        disabled={disabled}
        onClick={() => {
          const line = fresh();
          onChange([...lines, line]);
          setOpen(line.key);
        }}
      >
        {t("addLine")}
      </Button>
    </div>
  );
}
