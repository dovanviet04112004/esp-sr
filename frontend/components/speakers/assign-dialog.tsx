"use client";

import { Banner, Checkbox, LayerDialog, Radio, Select } from "@cloudflare/kumo";
import { WarningCircleIcon } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { hasCamera } from "@/components/devices/device-cards";
import { useSampleWords, type SampleStyle } from "@/components/samples/shared";
import { SkeletonLine } from "@/components/ui/skeleton";
import { shownInline, useNotify } from "@/components/ui/notify";
import { api } from "@/lib/api";
import { useFault } from "@/lib/fault";
import { SAMPLE_KEYS, type DeviceRow, type Page } from "@/lib/socket";

// Boards a person may be given work on: a picker, so one page of them is enough.
const kBoardsTake = 200;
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

/** Giao thu trên board: the chosen people get work on a board and record it on the board's own page, as face attendance
 *  assigns people to a kiosk (KEHOACH 10.7). It says first which phrases, read how, how many takes, and who is left out. */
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
  const [unpicked, setUnpicked] = useState<string[]>([]);
  const board = chosen || boards.data?.[0]?.deviceId || "";
  const recorders = useRecorders(board, given === undefined);
  const listed = given === undefined ? (recorders.data ?? []) : [];
  const speakerIds = given ?? listed.filter((one) => free(one) && !unpicked.includes(one.speaker.id)).map((one) => one.speaker.id);
  const boardName = (id: string) => {
    const one = boards.data?.find((row) => row.deviceId === id);
    return one?.name ?? id;
  };
  // The counts of every choice come from one preview of all phrases; who goes does not depend on the choice.
  const preview = useQuery({
    queryKey: ["recording", "assign-preview", board, speakerIds.join(",")],
    enabled: board !== "",
    retry: false,
    queryFn: () => api<Assigned>("/recording/sessions/assign", { method: "POST", json: { speakerIds, deviceId: board, phrases: "ALL", dryRun: true } }),
  });
  const give = useMutation({
    mutationFn: () => api<Assigned>("/recording/sessions/assign", { method: "POST", json: { speakerIds, deviceId: board, phrases } }),
    onSuccess: (done) => {
      void cache.invalidateQueries({ queryKey: SAMPLE_KEYS.all });
      notify.done(t("given", { count: done.assigned.length, board: boardName(done.deviceId) }), t("givenHint"));
      onDone?.();
      onClose();
    },
    onError: shownInline,
  });
  const seen = preview.data;
  const will = seen?.assigned ?? [];
  const left = seen?.skipped ?? [];
  const who = (one: { name: string | null; code: string }) => one.name ?? one.code;
  const countOf = (one: Phrases) => (!seen ? 0 : one === "WAKE" ? seen.wake : one === "COMMAND" ? seen.commands : seen.phrases);
  const count = countOf(phrases);
  const sample = (texts: string[], total: number) => texts.map((one) => `“${one}”`).join(", ") + (total > texts.length ? ", …" : "");
  const examplesOf = (one: Phrases) =>
    !seen ? undefined : one === "WAKE" ? sample(seen.examples.wake, seen.wake) : one === "COMMAND" ? sample(seen.examples.commands, seen.commands) : t("phrasesBoth");

  return (
    <LayerDialog.Root open onOpenChange={(open) => (open ? null : onClose())} dismissDisabled={give.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{fixedBoard ? t("assignHereTitle", { board: boardName(board) }) : t("assignTitle", { count: speakerIds.length })}</LayerDialog.Title>
        <LayerDialog.Description>{t("assignLead")}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-5">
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

            {given === undefined ? (
              <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
                <legend className="mb-2 p-0 font-medium">{t("people")}</legend>
                {!recorders.data ? (
                  <SkeletonLine minWidth={30} maxWidth={60} />
                ) : listed.length === 0 || !listed.some(free) ? (
                  <p className="m-0 text-pretty text-kumo-subtle">{listed.length === 0 ? t("peopleNone") : t("peopleNoneFree")}</p>
                ) : null}
                {listed.length > 0 ? (
                  <ul className="m-0 flex max-h-56 list-none flex-col overflow-y-auto rounded-lg border border-kumo-hairline p-0">
                    {listed.map((one) => (
                      <li key={one.speaker.id} className="flex items-center justify-between gap-3 border-b border-kumo-hairline px-3 py-2 last:border-0">
                        <Checkbox
                          label={words.speaker(one.speaker)}
                          checked={free(one) && !unpicked.includes(one.speaker.id)}
                          disabled={!free(one)}
                          onCheckedChange={(on) =>
                            setUnpicked((now) => (on ? now.filter((id) => id !== one.speaker.id) : [...now, one.speaker.id]))
                          }
                        />
                        {!free(one) ? (
                          <span className="shrink-0 text-sm text-kumo-subtle tabular-nums">
                            {one.consent !== "VALID" ? t("consentMissing") : t("busy", { done: one.done, total: one.total })}
                          </span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </fieldset>
            ) : null}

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

            {seen ? (
              <div className="flex flex-col gap-1 rounded-lg bg-kumo-tint px-3 py-2.5">
                <span className="font-medium">{t("each")}</span>
                <span className="tabular-nums">{t("eachSum", { phrases: count, styles: seen.styles.length, takes: seen.takes, total: count * seen.styles.length * seen.takes })}</span>
                <span className="text-sm text-pretty text-kumo-subtle">
                  {t("eachStyles", { styles: seen.styles.map((one) => words.style(one).toLowerCase()).join(", ") })}
                </span>
              </div>
            ) : null}

            {preview.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(preview.error)} /> : null}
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
          <LayerDialog.Actions.Primary loading={give.isPending} disabled={will.length === 0 || !board || count === 0} onClick={() => give.mutate()}>
            {t("give", { count: will.length })}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}
