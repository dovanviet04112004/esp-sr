"use client";

import { Button, Input } from "@cloudflare/kumo";
import { ArrowDownIcon, ArrowUpIcon, CaretDownIcon, CaretUpIcon, PlusIcon, TrashIcon } from "@phosphor-icons/react";
import { useTranslations } from "next-intl";
import { useId, useState, type ComponentProps } from "react";

import { spokenLine, type ActionKind, type SpokenLine } from "@/components/activities/shared";
import { soundsLike } from "@/lib/alike";
import { cn } from "@/lib/cn";
import { commandSetSchema } from "@/lib/generated/command_set";
import { RESPONSES } from "@/lib/generated/journal";
import type { CommandSetKind } from "@/lib/socket";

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

export interface CommandSetDetail extends CommandSetRow {
  commands: { id: string; text: string; response: string | null; reply: SpokenLine | null; ownReply: boolean }[];
  activities: { id: string; key: string; name: string; phrase: string; actions: ActionKind[] }[];
  devices: { deviceId: string; name: string | null; online: boolean; behind: boolean; commandsRefusal: string | null }[];
}

/** A line being edited, with a key that survives reordering. */
export interface EditedLine extends CommandLine {
  key: string;
}

type Faults = Record<number, Partial<Record<"id" | "text" | "reply", string>>>;

// The line is what people read and type most, so it takes the room the two codes leave.
const kFields = "grid min-w-0 flex-1 items-start gap-2 sm:grid-cols-[9.5rem_minmax(0,1fr)_minmax(0,1fr)]";
const LINE = commandSetSchema.shape.commands.element.shape;
const ID_MAX = LINE.id.maxLength ?? undefined;
const TEXT_MAX = LINE.text.maxLength ?? undefined;
const REPLY_MAX = 160;

let made = 0;

export function editable(lines: CommandLine[]): EditedLine[] {
  return lines.map((one) => ({ ...one, key: `line-${(made += 1)}` }));
}

/** A set's commands as the editor holds them: the reply is shown in words wherever they came from. */
export function linesOf(set: CommandSetDetail): EditedLine[] {
  return editable(set.commands.map((one) => ({ id: one.id, text: one.text, response: one.response, reply: one.reply?.text ?? "" })));
}

export function sendable(lines: EditedLine[]): { id: string; text: string; response?: string; reply?: string }[] {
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

type SayHere = (key: "repeatedIdAt" | "repeatedTextAt" | "badField", values?: { line: number }) => string;

/** What is wrong with the lines as they stand, found while typing so nothing waits for Save (KEHOACH 10.6):
 *  an id or a line an earlier or later row already holds, named by that row's number, and a code off its pattern.
 */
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
      note(at, "id", say("repeatedIdAt", { line: sameId + 1 }));
    }
    if (sameText >= 0) {
      note(at, "text", say("repeatedTextAt", { line: sameText + 1 }));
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

/** The commands of a set as rows to edit in place: id, line and reply, reorder, drop, add (KEHOACH 10.12). On a phone a
 *  row is one line until tapped open, so a set of fifty commands is not ten screens long; a row with a fault stays open. */
export function CommandEditor({
  lines,
  onChange,
  faults,
  disabled,
}: {
  lines: EditedLine[];
  onChange: (next: EditedLine[]) => void;
  faults: Faults;
  disabled?: boolean;
}) {
  const t = useTranslations("commands");
  const [open, setOpen] = useState<string | null>(null);
  const swap = (at: number, by: number) => {
    const next = [...lines];
    const [held] = next.splice(at, 1);
    if (held) {
      next.splice(at + by, 0, held);
    }
    onChange(next);
  };
  const edit = (at: number, patch: Partial<CommandLine>) => onChange(lines.map((one, i) => (i === at ? { ...one, ...patch } : one)));
  const alike = alikeIn(lines);
  return (
    <div className="flex flex-col gap-3">
      <div aria-hidden className="hidden items-center gap-2 text-sm text-kumo-subtle sm:flex">
        <span className="w-6 shrink-0" />
        <div className={kFields}>
          <span>{t("id")}</span>
          <span>{t("text")}</span>
          <span>{t("reply")}</span>
        </div>
        <div className="invisible flex shrink-0 gap-1">
          {[ArrowUpIcon, ArrowDownIcon, TrashIcon].map((icon, at) => (
            <Button key={at} variant="ghost" shape="square" icon={icon} tabIndex={-1} aria-label="" />
          ))}
        </div>
      </div>
      <ol className="m-0 flex list-none flex-col gap-3 p-0">
        {lines.map((line, at) => {
          const fault = faults[at];
          const shown = open === line.key || line.id === "" || line.text.trim() === "" || Boolean(fault?.id ?? fault?.text ?? fault?.reply);
          return (
            <li key={line.key} className="flex flex-col border-b border-kumo-hairline pb-3 last:border-0">
              <button
                type="button"
                className={cn("flex min-h-11 w-full items-center gap-2 text-start sm:hidden", shown && "hidden")}
                onClick={() => setOpen(line.key)}
              >
                <span className="w-6 shrink-0 text-sm text-kumo-subtle tabular-nums">{at + 1}</span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-medium">{line.text}</span>
                  <span className="truncate text-sm text-kumo-subtle">{line.reply || line.id}</span>
                </span>
                <CaretDownIcon size={16} className="shrink-0 text-kumo-subtle" aria-hidden />
              </button>
              <div className={cn("flex items-start gap-2", !shown && "hidden sm:flex")}>
                <span className="w-6 shrink-0 pt-2 text-sm text-kumo-subtle tabular-nums">{at + 1}</span>
                <div className={kFields}>
                  <Cell
                    label={t("id")}
                    fault={fault?.id}
                    placeholder={t("idHint")}
                    className="w-full font-mono"
                    maxLength={ID_MAX}
                    value={line.id}
                    disabled={disabled}
                    onChange={(e) => edit(at, { id: e.target.value.toLowerCase() })}
                  />
                  <Cell
                    label={t("text")}
                    fault={fault?.text}
                    warning={alike[at] === null ? undefined : t("alikeAt", { line: alike[at] + 1 })}
                    placeholder={t("textHint")}
                    className="w-full"
                    maxLength={TEXT_MAX}
                    value={line.text}
                    disabled={disabled}
                    onChange={(e) => edit(at, { text: e.target.value })}
                  />
                  <Cell
                    label={t("reply")}
                    fault={fault?.reply}
                    placeholder={t("replyHint")}
                    className="w-full"
                    maxLength={REPLY_MAX}
                    value={line.reply}
                    disabled={disabled}
                    onChange={(e) => edit(at, { reply: e.target.value })}
                  />
                </div>
                <div className="flex shrink-0 flex-col gap-1 sm:flex-row">
                  <Button variant="ghost" shape="square" icon={ArrowUpIcon} aria-label={t("up")} disabled={disabled || at === 0} onClick={() => swap(at, -1)} />
                  <Button
                    variant="ghost"
                    shape="square"
                    icon={ArrowDownIcon}
                    aria-label={t("down")}
                    disabled={disabled || at === lines.length - 1}
                    onClick={() => swap(at, 1)}
                  />
                  <Button
                    variant="ghost"
                    shape="square"
                    icon={TrashIcon}
                    aria-label={t("remove")}
                    disabled={disabled || lines.length === 1}
                    onClick={() => onChange(lines.filter((_, i) => i !== at))}
                  />
                  {open === line.key ? (
                    <Button variant="ghost" shape="square" icon={CaretUpIcon} aria-label={t("fold")} className="sm:hidden" onClick={() => setOpen(null)} />
                  ) : null}
                </div>
              </div>
            </li>
          );
        })}
      </ol>
      <Button
        variant="secondary"
        icon={PlusIcon}
        className="self-start"
        disabled={disabled}
        onClick={() => {
          const [fresh] = editable([{ id: "", text: "", response: null, reply: "" }]);
          onChange([...lines, fresh]);
          setOpen(fresh.key);
        }}
      >
        {t("addLine")}
      </Button>
    </div>
  );
}
