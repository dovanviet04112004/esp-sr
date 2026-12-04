"use client";

import { Button, Input } from "@cloudflare/kumo";
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, TrashIcon } from "@phosphor-icons/react";
import { useTranslations } from "next-intl";

import { commandSetSchema } from "@/lib/generated/command_set";

/** One command of a set, as the api holds it (contracts/schema/command_set.schema.json). */
export interface CommandLine {
  id: string;
  text: string;
  response: string | null;
}

export interface CommandSetRow {
  id: string;
  name: string;
  note: string | null;
  commandCount: number;
  deviceCount: number;
  behindCount: number;
  updatedAt: string;
}

export interface CommandSetDetail extends CommandSetRow {
  commands: CommandLine[];
  devices: { deviceId: string; name: string | null; online: boolean; behind: boolean; commandsRefusal: string | null }[];
}

/** A line being edited, with a key that survives reordering. */
export interface EditedLine extends CommandLine {
  key: string;
}

type Faults = Record<number, Partial<Record<"id" | "text" | "response", string>>>;

// The line is what people read and type most, so it takes the room the two codes leave.
const kFields = "grid min-w-0 flex-1 items-start gap-2 sm:grid-cols-[9.5rem_minmax(0,1fr)_9rem]";
const LINE = commandSetSchema.shape.commands.element.shape;
const ID_MAX = LINE.id.maxLength ?? undefined;
const TEXT_MAX = LINE.text.maxLength ?? undefined;

let made = 0;

export function editable(lines: CommandLine[]): EditedLine[] {
  return lines.map((one) => ({ ...one, key: `line-${(made += 1)}` }));
}

export function sendable(lines: EditedLine[]): { id: string; text: string; response?: string }[] {
  return lines.map(({ id, text, response }) => ({ id: id.trim(), text: text.trim(), ...(response?.trim() ? { response: response.trim() } : {}) }));
}

/** Which line and field each path of an api refusal names, such as commands.3.text. */
export function faultsOf(code: string, fields: string[], say: (key: "repeatedId" | "repeatedText" | "badField") => string): Faults {
  const faults: Faults = {};
  for (const path of fields) {
    const [, at, field] = path.match(/^commands\.(\d+)\.(id|text|response)$/) ?? [];
    if (at === undefined || field === undefined) {
      continue;
    }
    const message = code === "COMMAND_REPEATED" ? say(field === "id" ? "repeatedId" : "repeatedText") : say("badField");
    faults[Number(at)] = { ...faults[Number(at)], [field]: message };
  }
  return faults;
}

/** The commands of a set as rows to edit in place: id, line and reply, reorder, drop, add (KEHOACH 10.12). */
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
  const swap = (at: number, by: number) => {
    const next = [...lines];
    const [held] = next.splice(at, 1);
    if (held) {
      next.splice(at + by, 0, held);
    }
    onChange(next);
  };
  const edit = (at: number, patch: Partial<CommandLine>) => onChange(lines.map((one, i) => (i === at ? { ...one, ...patch } : one)));
  return (
    <div className="flex flex-col gap-3">
      <div aria-hidden className="hidden items-center gap-2 text-sm text-kumo-subtle sm:flex">
        <span className="w-6 shrink-0" />
        <div className={kFields}>
          <span>{t("id")}</span>
          <span>{t("text")}</span>
          <span>{t("response")}</span>
        </div>
        <div className="invisible flex shrink-0 gap-1">
          {[ArrowUpIcon, ArrowDownIcon, TrashIcon].map((icon, at) => (
            <Button key={at} variant="ghost" shape="square" icon={icon} tabIndex={-1} aria-label="" />
          ))}
        </div>
      </div>
      <ol className="m-0 flex list-none flex-col gap-3 p-0">
        {lines.map((line, at) => (
          <li key={line.key} className="flex items-start gap-2 border-b border-kumo-hairline pb-3 last:border-0">
            <span className="w-6 shrink-0 pt-2 text-sm text-kumo-subtle tabular-nums">{at + 1}</span>
            <div className={kFields}>
              <span className="text-xs text-kumo-subtle sm:hidden">{t("id")}</span>
              <Input
                aria-label={t("id")}
                placeholder={t("idHint")}
                className="w-full font-mono"
                maxLength={ID_MAX}
                value={line.id}
                disabled={disabled}
                error={faults[at]?.id}
                onChange={(e) => edit(at, { id: e.target.value.toLowerCase() })}
              />
              <span className="text-xs text-kumo-subtle sm:hidden">{t("text")}</span>
              <Input
                aria-label={t("text")}
                placeholder={t("textHint")}
                className="w-full"
                maxLength={TEXT_MAX}
                value={line.text}
                disabled={disabled}
                error={faults[at]?.text}
                onChange={(e) => edit(at, { text: e.target.value })}
              />
              <span className="text-xs text-kumo-subtle sm:hidden">{t("response")}</span>
              <Input
                aria-label={t("response")}
                placeholder={t("responseHint")}
                className="w-full font-mono"
                maxLength={ID_MAX}
                value={line.response ?? ""}
                disabled={disabled}
                error={faults[at]?.response}
                onChange={(e) => edit(at, { response: e.target.value || null })}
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
            </div>
          </li>
        ))}
      </ol>
      <Button
        variant="secondary"
        icon={PlusIcon}
        className="self-start"
        disabled={disabled}
        onClick={() => onChange([...lines, ...editable([{ id: "", text: "", response: null }])])}
      >
        {t("addLine")}
      </Button>
    </div>
  );
}
