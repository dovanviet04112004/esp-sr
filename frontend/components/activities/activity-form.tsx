"use client";

import { Banner, Button, Checkbox, Combobox, Input, LayerCard, Select } from "@cloudflare/kumo";
import { ArrowDownIcon, ArrowUpIcon, CameraIcon, MicrophoneIcon, TrashIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useId, useState, type ReactNode } from "react";

import { useCommandSets } from "@/components/commands/send-set";
import { AsideCard } from "@/components/ui/page";
import { soundsLike } from "@/lib/alike";
import { api, ApiError } from "@/lib/api";
import { useFault } from "@/lib/fault";
import { fold } from "@/lib/format";

import {
  ACTIVITY_KEYS,
  linesOf,
  OBJECT_CHECKS,
  PHOTO_CHECKS,
  spokenLine,
  templatesOf,
  useActivityOptions,
  useSharedLines,
  type ActionKind,
  type Activity,
  type ObjectChoice,
  type PhotoCheck,
  type SpokenLine,
  type VoiceStanding,
} from "./shared";
import { VoicePlay } from "./voice-state";

const ACTIONS_MAX = 5;
export const OBJECTS_MAX = 4;
const PHRASE_MAX = 32;
const NAME_MAX = 48;
export const LINE_MAX = 160;
// The choices of "skip after": never, at any time, then after one to five tries; the api takes up to nine.
const NEVER = "never";
const SKIPS = [NEVER, "0", "1", "2", "3", "4", "5"] as const;
const NEW_PHOTO: Omit<DraftAction, "key" | "kind"> = { objects: [], checks: ["DARK", "BRIGHT", "BLURRY"], skipAfter: 3, sayAsk: "", sayMissing: "" };

interface DraftAction {
  /** Survives reordering, as the rows of a command set do. */
  key: string;
  kind: ActionKind;
  objects: ObjectChoice[];
  checks: PhotoCheck[];
  skipAfter: number | null;
  sayAsk: string;
  sayMissing: string;
}

/** A kind of work being typed; an empty line is one left to the template. */
export interface Draft {
  name: string;
  phrase: string;
  setIds: string[];
  sayOpen: string;
  sayDone: string;
  actions: DraftAction[];
}

let made = 0;
const keyed = (action: Omit<DraftAction, "key">): DraftAction => ({ ...action, key: `action-${(made += 1)}` });

/** What an empty form starts from: one picture and one note, the shape most kinds of work have. */
export function blankDraft(setIds: string[]): Draft {
  return {
    name: "",
    phrase: "",
    setIds,
    sayOpen: "",
    sayDone: "",
    actions: [keyed({ kind: "PHOTO", ...NEW_PHOTO }), keyed({ kind: "NOTE", ...NEW_PHOTO, checks: [], skipAfter: null })],
  };
}

export function draftOf(held: Activity): Draft {
  return {
    name: held.name,
    phrase: held.phrase,
    setIds: held.sets.map((one) => one.id),
    sayOpen: held.sayOpen ?? "",
    sayDone: held.sayDone ?? "",
    actions: held.actions.map((action) =>
      keyed({
        kind: action.kind,
        objects: action.objects.map((one) => ({ ...one, missing: 0, missingOn: [] })),
        checks: action.checks,
        skipAfter: action.skipAfter,
        sayAsk: action.sayAsk ?? "",
        sayMissing: action.sayMissing ?? "",
      }),
    ),
  };
}

/** The body the api takes for a draft, a blank line as null. */
export function bodyOf(draft: Draft) {
  const line = (text: string) => (text.trim() === "" ? null : text.trim());
  return {
    name: draft.name.trim(),
    phrase: draft.phrase.trim(),
    setIds: draft.setIds,
    sayOpen: line(draft.sayOpen),
    sayDone: line(draft.sayDone),
    actions: draft.actions.map((action) =>
      action.kind === "NOTE"
        ? { kind: action.kind, sayAsk: line(action.sayAsk) }
        : {
            kind: action.kind,
            objects: action.objects.map((one) => one.name),
            checks: action.checks.filter((check) => action.objects.length > 0 || !OBJECT_CHECKS.includes(check)),
            skipAfter: action.skipAfter,
            sayAsk: line(action.sayAsk),
            sayMissing: action.objects.length > 0 ? line(action.sayMissing) : null,
          },
    ),
  };
}

export function complete(draft: Draft): boolean {
  return draft.name.trim() !== "" && draft.phrase.trim() !== "" && draft.actions.length > 0;
}

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <LayerCard>
      <LayerCard.Secondary className="flex-wrap justify-between gap-x-3 gap-y-0">
        <span>{title}</span>
        {hint ? <span className="text-sm font-normal text-kumo-subtle">{hint}</span> : null}
      </LayerCard.Secondary>
      <LayerCard.Primary className="flex flex-col gap-4">{children}</LayerCard.Primary>
    </LayerCard>
  );
}

/** Which objects a picture must show, any one of them: picked from what boards' models know, never typed (KEHOACH 10.17). */
function ObjectPick({ value, onChange, disabled }: { value: ObjectChoice[]; onChange: (next: ObjectChoice[]) => void; disabled?: boolean }) {
  const t = useTranslations("activities");
  const common = useTranslations("common");
  const choices = useQuery({ queryKey: ACTIVITY_KEYS.objects, queryFn: () => api<{ rows: ObjectChoice[] }>("/activities/objects"), select: (held) => held.rows });
  const known = new Map((choices.data ?? []).map((one) => [one.name, one]));
  const shown = value.map((one) => known.get(one.name) ?? one);
  const lacking = shown.filter((one) => one.missing > 0);
  return (
    <div className="flex flex-col gap-1.5">
      <Combobox
        multiple
        items={choices.data ?? []}
        value={shown}
        // Escape on the closed list empties it by default, where people press it to close the list.
        onValueChange={(next, details) => (details.reason === "escape-key" ? null : onChange((next as ObjectChoice[]).slice(0, OBJECTS_MAX)))}
        itemToStringLabel={(one: ObjectChoice) => one.label}
        isItemEqualToValue={(one: ObjectChoice, other: ObjectChoice) => one.name === other.name}
        filter={(one: ObjectChoice, typed: string) => fold(`${one.label} ${one.name}`).includes(fold(typed.trim()))}
        label={t("objects")}
        description={value.length === 0 ? t("objectsAny") : t("objectsHint", { max: OBJECTS_MAX })}
        disabled={disabled}
      >
        <Combobox.TriggerMultipleWithInput
          className="w-full"
          placeholder={t("objectsPick")}
          value={shown}
          renderItem={(one: ObjectChoice) => (
            <Combobox.Chip key={one.name}>
              {one.label}
            </Combobox.Chip>
          )}
        />
        <Combobox.Content className="max-h-72 overflow-y-auto">
          <Combobox.Empty>{common("noMatch")}</Combobox.Empty>
          <Combobox.List>
            {(one: ObjectChoice) => (
              <Combobox.Item key={one.name} value={one}>
                <span className="flex w-full items-baseline justify-between gap-4">
                  <span>{one.label}</span>
                  <span className="text-sm text-kumo-subtle">{one.missing > 0 ? t("objectMissing", { count: one.missing }) : one.name}</span>
                </span>
              </Combobox.Item>
            )}
          </Combobox.List>
        </Combobox.Content>
      </Combobox>
      {lacking.map((one) => (
        <p key={one.name} className="m-0 text-sm text-pretty text-kumo-danger">
          {t("objectLacking", { object: one.label, boards: one.missingOn.join(", "), more: Math.max(0, one.missing - one.missingOn.length) })}
        </p>
      ))}
    </div>
  );
}

/** One thing to do within the work, in its place in the order. */
function ActionBlock({
  action,
  at,
  count,
  template,
  fault,
  disabled,
  onChange,
  onMove,
  onRemove,
}: {
  action: DraftAction;
  at: number;
  count: number;
  template: { ask: string; missing: string | null };
  fault: (field: "sayAsk" | "sayMissing") => string | undefined;
  disabled?: boolean;
  onChange: (patch: Partial<DraftAction>) => void;
  onMove: (by: number) => void;
  onRemove: () => void;
}) {
  const t = useTranslations("activities");
  const title = useId();
  const photo = action.kind === "PHOTO";
  return (
    <li aria-labelledby={title} className="flex flex-col gap-4 rounded-lg border border-kumo-line p-4">
      <div className="flex items-center gap-2">
        {photo ? <CameraIcon size={20} aria-hidden /> : <MicrophoneIcon size={20} aria-hidden />}
        <h3 id={title} className="m-0 min-w-0 flex-1 text-base font-semibold">
          {`${at + 1}. ${t(photo ? "actionPHOTO" : "actionNOTE")}`}
        </h3>
        <Button variant="ghost" shape="square" size="sm" icon={ArrowUpIcon} aria-label={t("up")} disabled={disabled || at === 0} onClick={() => onMove(-1)} />
        <Button variant="ghost" shape="square" size="sm" icon={ArrowDownIcon} aria-label={t("down")} disabled={disabled || at === count - 1} onClick={() => onMove(1)} />
        <Button variant="ghost" shape="square" size="sm" icon={TrashIcon} aria-label={t("removeAction")} disabled={disabled || count === 1} onClick={onRemove} />
      </div>
      {photo ? (
        <>
          <ObjectPick value={action.objects} disabled={disabled} onChange={(objects) => onChange({ objects })} />
          <Checkbox.Group
            legend={t("checks")}
            description={t("checksHint")}
            value={action.checks}
            disabled={disabled}
            onValueChange={(next) => onChange({ checks: PHOTO_CHECKS.filter((check) => next.includes(check)) })}
          >
            <div className="flex flex-col gap-x-6 gap-y-2 sm:flex-row sm:flex-wrap">
              {PHOTO_CHECKS.map((check) => (
                <Checkbox.Item key={check} value={check} label={t(`check_${check}`)} disabled={action.objects.length === 0 && OBJECT_CHECKS.includes(check)} />
              ))}
            </div>
          </Checkbox.Group>
          <Select
            label={t("skip")}
            value={action.skipAfter === null ? NEVER : String(action.skipAfter)}
            onValueChange={(next) => onChange({ skipAfter: next === NEVER || next === null ? null : Number(next) })}
            items={Object.fromEntries(SKIPS.map((one) => [one, one === NEVER ? t("skipNever") : one === "0" ? t("skipAny") : t("skipAfter", { count: Number(one) })]))}
            disabled={disabled}
            className="w-full"
          />
        </>
      ) : null}
      <Input
        label={t(photo ? "sayAsk" : "sayNote")}
        placeholder={template.ask}
        maxLength={LINE_MAX}
        value={action.sayAsk}
        error={fault("sayAsk")}
        disabled={disabled}
        onChange={(event) => onChange({ sayAsk: event.target.value })}
      />
      {photo && template.missing ? (
        <Input
          label={t("sayMissing")}
          placeholder={template.missing}
          maxLength={LINE_MAX}
          value={action.sayMissing}
          error={fault("sayMissing")}
          disabled={disabled}
          onChange={(event) => onChange({ sayMissing: event.target.value })}
        />
      ) : null}
    </li>
  );
}

interface Turn {
  who: "person" | "board";
  text: string;
}

/** The conversation a kind of work leads through, as it stands in the form: what people say, and what the board answers,
 *  each line heard where it has been spoken (KEHOACH 3.22). */
export function Script({ draft, held }: { draft: Draft; held?: Activity }) {
  const t = useTranslations("activities");
  const shared = useSharedLines();
  const templates = templatesOf(draft.phrase, draft.actions);
  const spoken = new Map<string, VoiceStanding>(
    [...(held ? linesOf(held) : []), ...(shared.data ?? [])].filter((line): line is SpokenLine => line !== null).map((line) => [line.text, line.voice]),
  );
  const said = (own: string, template: string) => spokenLine(own) || template;
  const sharedLine = (key: string) => shared.data?.find((one) => one.key === key)?.text ?? "";
  const turns: Turn[] = [
    { who: "person", text: t("turnCall", { phrase: draft.phrase.trim() || "…" }) },
    { who: "board", text: said(draft.sayOpen, templates.open) },
  ];
  draft.actions.forEach((action, at) => {
    turns.push({ who: "board", text: said(action.sayAsk, templates.actions[at]?.ask ?? "") });
    if (action.kind === "PHOTO") {
      turns.push(
        { who: "person", text: t("turnShoot") },
        { who: "board", text: sharedLine("shooting") },
        { who: "board", text: sharedLine("good") },
      );
    } else {
      turns.push({ who: "person", text: t("turnNote") });
    }
  });
  turns.push({ who: "board", text: said(draft.sayDone, templates.done) });
  return (
    <AsideCard title={t("scriptTitle")}>
      <ol className="m-0 flex list-none flex-col gap-2 p-0">
        {turns.map((turn, at) => (
          <li key={at} className={turn.who === "person" ? "flex justify-end" : "flex items-center gap-1"}>
            {turn.who === "board" ? <VoicePlay voice={spoken.get(turn.text)} text={turn.text} /> : null}
            <span
              className={
                turn.who === "person"
                  ? "max-w-[85%] rounded-lg bg-kumo-brand/10 px-3 py-1.5 text-pretty"
                  : "max-w-[85%] rounded-lg bg-kumo-tint px-3 py-1.5 text-pretty"
              }
            >
              <span className="sr-only">{`${t(turn.who === "person" ? "turnPerson" : "turnBoard")}: `}</span>
              {turn.text}
            </span>
          </li>
        ))}
      </ol>
      <p className="m-0 mt-3 text-sm text-pretty text-kumo-subtle">{t("scriptHint")}</p>
    </AsideCard>
  );
}

/** The fields of a kind of work: what it is called, its actions in order, what is said as it begins and ends, and the sets
 *  that hold it (KEHOACH 10.17). */
export function ActivityForm({
  draft,
  onChange,
  error,
  ownId,
  builtIn,
  disabled,
}: {
  draft: Draft;
  onChange: (next: Draft) => void;
  error: unknown;
  /** The work being edited, which its own phrase is not compared with. */
  ownId?: string;
  /** The work every set holds, whose sets nobody chooses. */
  builtIn?: boolean;
  disabled?: boolean;
}) {
  const t = useTranslations("activities");
  const faultOf = useFault();
  const sets = useCommandSets();
  const others = useActivityOptions();
  const alike = others.data?.find((one) => one.id !== ownId && soundsLike(one.phrase, draft.phrase));
  const refusal = error instanceof ApiError ? error : null;
  const [phraseTouched, setPhraseTouched] = useState(draft.phrase !== "");
  const templates = templatesOf(draft.phrase, draft.actions);
  const works = (sets.data?.rows ?? []).filter((one) => one.kind === "ACTIVITIES");
  // A line the api refused is told at its own field; anything else is told once, above the form's foot.
  const lineFault = refusal && (refusal.code === "LINE_CHARS" || refusal.code === "LINE_LONG") ? refusal : null;
  const at = (field: string) => (lineFault?.fields.includes(field) ? faultOf(lineFault) : undefined);
  const set = (patch: Partial<Draft>) => onChange({ ...draft, ...patch });
  const move = (from: number, by: number) => {
    const next = [...draft.actions];
    const [held] = next.splice(from, 1);
    if (held) {
      next.splice(from + by, 0, held);
    }
    set({ actions: next });
  };
  const add = (kind: ActionKind) => set({ actions: [...draft.actions, keyed({ kind, ...NEW_PHOTO, ...(kind === "NOTE" ? { checks: [], skipAfter: null } : {}) })] });
  return (
    <div className="flex flex-col gap-6">
      <Section title={t("basics")}>
        <div className="grid items-start gap-4 sm:grid-cols-2">
          <Input
            label={t("name")}
            maxLength={NAME_MAX}
            value={draft.name}
            disabled={disabled}
            onChange={(event) => {
              const name = event.target.value;
              set({ name, ...(phraseTouched ? {} : { phrase: name.toLowerCase().slice(0, PHRASE_MAX) }) });
            }}
          />
          <Input
            label={t("phrase")}
            description={
              alike ? (
                <span className="text-kumo-warning">{t("phraseAlike", { phrase: alike.phrase, name: alike.name })}</span>
              ) : (
                t("phraseHint", { phrase: draft.phrase.trim() || "…" })
              )
            }
            maxLength={PHRASE_MAX}
            value={draft.phrase}
            disabled={disabled}
            onChange={(event) => {
              setPhraseTouched(true);
              set({ phrase: event.target.value });
            }}
          />
        </div>
      </Section>

      <Section title={t("actionsTitle")} hint={t("actionsHint", { max: ACTIONS_MAX })}>
        <ol className="m-0 flex list-none flex-col gap-4 p-0">
          {draft.actions.map((action, index) => (
            <ActionBlock
              key={action.key}
              action={action}
              at={index}
              count={draft.actions.length}
              template={templates.actions[index] ?? { ask: "", missing: null }}
              fault={(field) => at(`actions.${index}.${field}`)}
              disabled={disabled}
              onChange={(patch) => set({ actions: draft.actions.map((one, i) => (i === index ? { ...one, ...patch } : one)) })}
              onMove={(by) => move(index, by)}
              onRemove={() => set({ actions: draft.actions.filter((_, i) => i !== index) })}
            />
          ))}
        </ol>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" icon={CameraIcon} disabled={disabled || draft.actions.length >= ACTIONS_MAX} onClick={() => add("PHOTO")}>
            {t("addPHOTO")}
          </Button>
          <Button variant="secondary" icon={MicrophoneIcon} disabled={disabled || draft.actions.length >= ACTIONS_MAX} onClick={() => add("NOTE")}>
            {t("addNOTE")}
          </Button>
        </div>
      </Section>

      <Section title={t("framesTitle")} hint={t("linesHint")}>
        <div className="grid items-start gap-4 sm:grid-cols-2">
          <Input label={t("sayOpen")} placeholder={templates.open} maxLength={LINE_MAX} value={draft.sayOpen} error={at("sayOpen")} disabled={disabled} onChange={(event) => set({ sayOpen: event.target.value })} />
          <Input label={t("sayDone")} placeholder={templates.done} maxLength={LINE_MAX} value={draft.sayDone} error={at("sayDone")} disabled={disabled} onChange={(event) => set({ sayDone: event.target.value })} />
        </div>
      </Section>

      <Section title={t("setsTitle")}>
        {builtIn ? (
          <p className="m-0 text-pretty text-kumo-subtle">{t("setsEvery")}</p>
        ) : works.length === 0 ? (
          <p className="m-0 text-kumo-subtle">{t("setsNone")}</p>
        ) : (
          <Checkbox.Group
            legend={t("setsLegend")}
            description={draft.setIds.length === 0 ? t("setsEmpty") : t("setsHint")}
            value={draft.setIds}
            disabled={disabled}
            onValueChange={(next) => set({ setIds: next })}
          >
            {works.map((one) => (
              <Checkbox.Item key={one.id} value={one.id} label={one.name} />
            ))}
          </Checkbox.Group>
        )}
      </Section>

      {refusal && !lineFault ? (
        <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(refusal)} />
      ) : null}
    </div>
  );
}
