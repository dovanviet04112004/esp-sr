"use client";

import { Banner, Checkbox, Input, LayerDialog, Radio, Select } from "@cloudflare/kumo";
import { WarningCircleIcon } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { hasCamera } from "@/components/devices/device-cards";
import { StylePicker, TakesPicker, useSampleWords, type SampleStyle, type SpeakerRow } from "@/components/samples/shared";
import { useSettled } from "@/components/ui/filter-bar";
import { SkeletonLine } from "@/components/ui/skeleton";
import { shownInline, useNotify } from "@/components/ui/notify";
import { Link } from "@/i18n/navigation";
import { api, ApiError } from "@/lib/api";
import { useFault } from "@/lib/fault";
import { SAMPLE_KEYS, type DeviceRow, type Page } from "@/lib/socket";

// Boards a person may be given work on, and people to pick: pickers, so one page of each is enough.
const kBoardsTake = 200;
const kPeopleTake = 50;
const kSecondsPerMinute = 60;
const PHRASES = ["ALL", "WAKE", "COMMAND"] as const;
type Phrases = (typeof PHRASES)[number];

export interface AssignPerson {
  speakerId: string;
  code: string;
  name: string | null;
  reason: string | null;
  sessionId: string | null;
}

interface Assigned {
  deviceId: string;
  phrases: number;
  wake: number;
  commands: number;
  styles: SampleStyle[];
  takes: number;
  perPerson: number;
  perPersonSeconds: number;
  examples: { wake: string[]; commands: string[] };
  assigned: AssignPerson[];
  skipped: AssignPerson[];
}

/** A person on a board's list of recorders, with the work they have open there (KEHOACH 10.7). */
export interface Recorder {
  speaker: { id: string; code: string; name: string | null };
  consent: "VALID" | "MISSING";
  sessionId: string | null;
  done: number;
  total: number;
  nextStyle: SampleStyle | null;
  addedAt: string;
}

export function useRecorders(deviceId: string, enabled = true) {
  return useQuery({
    queryKey: SAMPLE_KEYS.recorders(deviceId),
    enabled: enabled && deviceId !== "",
    queryFn: () => api<Recorder[]>(`/devices/${encodeURIComponent(deviceId)}/recorders`),
  });
}

/** The boards whose own page records samples, online ones first: the camera boards, as the api's RECORDING_BOARDS. */
export function useRecordingBoards(enabled = true) {
  return useQuery({
    queryKey: ["devices", "recording-boards"],
    enabled,
    queryFn: async () =>
      (await api<Page<DeviceRow>>(`/devices?take=${kBoardsTake}`)).rows
        .filter((one) => one.status === "ACTIVE" && hasCamera(one))
        .sort((a, b) => Number(b.online) - Number(a.online) || (a.name ?? a.deviceId).localeCompare(b.name ?? b.deviceId)),
  });
}

const free = (one: Recorder) => one.consent === "VALID" && one.sessionId === null;
const faultCode = (error: unknown) => (error instanceof ApiError ? error.code : null);

/** Giao thu: who records on a board, which phrases, read in which styles and how many takes, said in full before
 *  anything is given (KEHOACH 10.7). Opened from a board it picks people; from the speakers list they are given. */
export function AssignToBoard({
  speakerIds: given,
  deviceId: fixedBoard,
  onClose,
  onDone,
}: {
  speakerIds?: string[];
  deviceId?: string;
  onClose: () => void;
  onDone?: () => void;
}) {
  const t = useTranslations("boardWork");
  const common = useTranslations("common");
  const words = useSampleWords();
  const notify = useNotify();
  const faultOf = useFault();
  const cache = useQueryClient();
  const boards = useRecordingBoards();
  const [chosen, setChosen] = useState(fixedBoard ?? "");
  const [phrases, setPhrases] = useState<Phrases>("ALL");
  const [styles, setStyles] = useState<SampleStyle[] | null>(null);
  const [takes, setTakes] = useState<number | null>(null);
  const [picked, setPicked] = useState<string[] | null>(null);
  const board = chosen || boards.data?.[0]?.deviceId || "";
  const recorders = useRecorders(board, given === undefined);
  const speakerIds = given ?? picked ?? (recorders.data ?? []).filter(free).map((one) => one.speaker.id);
  const boardName = (id: string) => boards.data?.find((row) => row.deviceId === id)?.name ?? id;
  // The counts of every choice and the defaults come from one preview of all phrases; who goes does not depend on them.
  const preview = useQuery({
    queryKey: ["recording", "assign-preview", board, speakerIds.join(",")],
    enabled: board !== "",
    retry: false,
    queryFn: () => api<Assigned>("/recording/sessions/assign", { method: "POST", json: { speakerIds, deviceId: board, phrases: "ALL", dryRun: true } }),
  });
  const seen = preview.data;
  const pickedStyles = styles ?? seen?.styles ?? [];
  const pickedTakes = takes ?? seen?.takes ?? 1;
  const give = useMutation({
    mutationFn: () =>
      api<Assigned>("/recording/sessions/assign", {
        method: "POST",
        json: { speakerIds, deviceId: board, phrases, styles: pickedStyles, takes: pickedTakes },
      }),
    onSuccess: (done) => {
      void cache.invalidateQueries({ queryKey: SAMPLE_KEYS.all });
      notify.done(t("given", { count: done.assigned.length, board: boardName(done.deviceId) }), t("givenHint"));
      onDone?.();
      onClose();
    },
    onError: shownInline,
  });
  const will = seen?.assigned ?? [];
  const left = seen?.skipped ?? [];
  const who = (one: { name: string | null; code: string }) => one.name ?? one.code;
  const countOf = (one: Phrases) => (!seen ? 0 : one === "WAKE" ? seen.wake : one === "COMMAND" ? seen.commands : seen.phrases);
  const count = countOf(phrases);
  const total = count * pickedStyles.length * pickedTakes;
  const secondsPerTake = seen && seen.perPerson > 0 ? seen.perPersonSeconds / seen.perPerson : 0;
  const sample = (texts: string[], all: number) => texts.map((one) => `“${one}”`).join(", ") + (all > texts.length ? ", …" : "");
  const examplesOf = (one: Phrases) =>
    !seen ? undefined : one === "WAKE" ? sample(seen.examples.wake, seen.wake) : one === "COMMAND" ? sample(seen.examples.commands, seen.commands) : t("phrasesBoth");

  return (
    <LayerDialog.Root open onOpenChange={(open) => (open ? null : onClose())} dismissDisabled={give.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>
          {fixedBoard ? t("assignHereTitle", { board: boardName(board) }) : given ? t("assignTitle", { count: given.length }) : t("assignAnyTitle")}
        </LayerDialog.Title>
        <LayerDialog.Description>{t("assignLead")}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-6">
            {boards.data && boards.data.length === 0 ? (
              <Banner variant="alert" icon={<WarningCircleIcon weight="fill" />} title={t("noBoards")} description={t("noBoardsHint")} />
            ) : fixedBoard === undefined ? (
              <Select
                label={t("board")}
                value={board}
                onValueChange={(next) => setChosen(String(next ?? ""))}
                items={Object.fromEntries(
                  (boards.data ?? []).map((one) => [one.deviceId, t(one.online ? "boardOnline" : "boardOffline", { board: one.name ?? one.deviceId })]),
                )}
                className="w-full"
              />
            ) : null}

            {given === undefined ? <PeoplePicker recorders={recorders.data} picked={speakerIds} onChange={setPicked} /> : null}

            <Radio.Group legend={t("phrases")} appearance="card" value={phrases} onValueChange={(next) => setPhrases(next as Phrases)}>
              {PHRASES.map((one) => (
                <Radio.Item
                  key={one}
                  value={one}
                  disabled={seen !== undefined && countOf(one) === 0}
                  label={seen ? `${t(`phrases_${one}`)} · ${t("phrasesCount", { count: countOf(one) })}` : t(`phrases_${one}`)}
                  description={examplesOf(one)}
                />
              ))}
            </Radio.Group>

            {seen ? <StylePicker picked={pickedStyles} onChange={setStyles} /> : preview.isPending ? <SkeletonLine minWidth={40} maxWidth={80} /> : null}
            {seen ? <TakesPicker takes={pickedTakes} onChange={setTakes} /> : null}

            {seen ? (
              <div className="flex flex-col gap-1 rounded-lg bg-kumo-tint px-3 py-2.5">
                <span className="font-medium">{t("each")}</span>
                <span className="tabular-nums">
                  {t("eachSum", {
                    phrases: count,
                    styles: pickedStyles.length,
                    takes: pickedTakes,
                    total,
                    minutes: Math.max(1, Math.round((total * secondsPerTake) / kSecondsPerMinute)),
                  })}
                </span>
                {pickedStyles.length > 0 ? (
                  <span className="text-sm text-pretty text-kumo-subtle">
                    {t("eachOrder", { order: pickedStyles.map((one) => words.style(one)).join(" → ") })}
                  </span>
                ) : null}
              </div>
            ) : null}

            {preview.isError ? (
              <Banner
                variant="error"
                icon={<WarningCircleIcon weight="fill" />}
                title={faultOf(preview.error)}
                description={
                  faultCode(preview.error) === "PHRASES_NONE" ? (
                    <Link href="/phrases" className="text-kumo-link hover:underline">
                      {t("toPhrases")}
                    </Link>
                  ) : undefined
                }
              />
            ) : null}
            {seen && speakerIds.length > 0 ? (
              <div className="flex flex-col gap-2">
                <p className="m-0 text-pretty">{will.length > 0 ? t("willRecord", { count: will.length, board: boardName(board) }) : t("nobodyGoes")}</p>
                {will.length > 0 ? <p className="m-0 text-sm text-pretty text-kumo-subtle">{will.map(who).join(", ")}</p> : null}
                {left.length > 0 ? (
                  <ul className="m-0 flex max-h-48 list-none flex-col overflow-y-auto rounded-lg border border-kumo-hairline p-0">
                    {left.map((one) => (
                      <li key={one.speakerId} className="flex flex-col border-b border-kumo-hairline px-3 py-2 last:border-0">
                        <span className="truncate">{who(one)}</span>
                        <span className="text-sm text-pretty text-kumo-subtle">{t(`skip_${one.reason ?? "SPEAKER_NOT_FOUND"}`)}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}
            {give.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(give.error)} /> : null}
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary
            loading={give.isPending}
            disabled={will.length === 0 || !board || count === 0 || pickedStyles.length === 0}
            onClick={() => give.mutate()}
          >
            {t("give", { count: will.length })}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}

/** Ai thu: people with a valid consent, searched on the server; those who recorded on this board come first, and those
 *  with work open here show why they cannot take more. */
function PeoplePicker({
  recorders,
  picked,
  onChange,
}: {
  recorders: Recorder[] | undefined;
  picked: string[];
  onChange: (next: string[]) => void;
}) {
  const t = useTranslations("boardWork");
  const words = useSampleWords();
  const [typed, setTyped] = useState("");
  const settled = useSettled(typed.trim());
  const people = useQuery({
    queryKey: ["speakers", "list", `consent=VALID&search=${settled}&pick`],
    queryFn: () => api<Page<SpeakerRow>>(`/speakers?consent=VALID&take=${kPeopleTake}${settled ? `&search=${encodeURIComponent(settled)}` : ""}`),
  });
  const here = new Map((recorders ?? []).map((one) => [one.speaker.id, one]));
  const rows = [...(people.data?.rows ?? [])].sort((a, b) => Number(here.has(b.id)) - Number(here.has(a.id)));
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
      <legend className="mb-2 p-0 font-medium">{t("people")}</legend>
      <Input aria-label={t("peopleSearch")} placeholder={t("peopleSearch")} value={typed} onChange={(event) => setTyped(event.target.value)} />
      <ul className="m-0 flex max-h-56 list-none flex-col overflow-y-auto rounded-lg border border-kumo-hairline p-0">
        {!people.data ? (
          <li className="p-3">
            <SkeletonLine minWidth={30} maxWidth={60} />
          </li>
        ) : rows.length === 0 ? (
          <li className="p-3 text-sm text-pretty text-kumo-subtle">
            {settled ? (
              t("peopleNone")
            ) : (
              <>
                {t("peopleEmpty")}{" "}
                <Link href="/speakers" className="text-kumo-link hover:underline">
                  {t("toSpeakers")}
                </Link>
              </>
            )}
          </li>
        ) : (
          rows.map((one) => {
            const mine = here.get(one.id);
            const busy = mine !== undefined && mine.sessionId !== null;
            return (
              <li key={one.id} className="flex items-center justify-between gap-3 border-b border-kumo-hairline px-3 py-2 last:border-0">
                <Checkbox
                  label={words.speaker(one)}
                  checked={!busy && picked.includes(one.id)}
                  disabled={busy}
                  onCheckedChange={(on) => onChange(on ? [...picked, one.id] : picked.filter((id) => id !== one.id))}
                />
                {busy ? (
                  <span className="shrink-0 text-sm text-kumo-subtle tabular-nums">{t("busy", { done: mine.done, total: mine.total })}</span>
                ) : mine ? (
                  <span className="shrink-0 text-sm text-kumo-subtle">{t("recordedHere")}</span>
                ) : null}
              </li>
            );
          })
        )}
      </ul>
    </fieldset>
  );
}
