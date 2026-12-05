"use client";

import { Banner, Checkbox, Input, LayerDialog, Select } from "@cloudflare/kumo";
import { WarningCircleIcon } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { hasCamera } from "@/components/devices/device-cards";
import { type SpeakerRow } from "@/components/samples/shared";
import { useSettled } from "@/components/ui/filter-bar";
import { shownInline, useNotify } from "@/components/ui/notify";
import { api } from "@/lib/api";
import { useFault } from "@/lib/fault";
import { SAMPLE_KEYS, type DeviceRow, type Page } from "@/lib/socket";

// Boards a person may be given work on, and people to pick from a board's page: pickers, so a page of each is enough.
const kBoardsTake = 200;
const kPeopleTake = 50;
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
  assigned: AssignPerson[];
  skipped: AssignPerson[];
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

/** Giao thu trên board: the chosen people go onto a board's waiting list and record on its own page, as face attendance
 *  assigns people to a kiosk (KEHOACH 10.7); who goes and who is left out, and why, shows before anything is given. */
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
  const notify = useNotify();
  const faultOf = useFault();
  const cache = useQueryClient();
  const boards = useRecordingBoards();
  const [chosen, setChosen] = useState(fixedBoard ?? "");
  const [phrases, setPhrases] = useState<Phrases>("ALL");
  const [picked, setPicked] = useState<string[]>([]);
  const [typed, setTyped] = useState("");
  const settled = useSettled(typed.trim());
  // Opened from a board, the people are picked here among those with a valid consent.
  const people = useQuery({
    queryKey: ["speakers", "list", `consent=VALID&search=${settled}&pick`],
    enabled: given === undefined,
    queryFn: () => api<Page<SpeakerRow>>(`/speakers?consent=VALID&take=${kPeopleTake}${settled ? `&search=${encodeURIComponent(settled)}` : ""}`),
  });
  const speakerIds = given ?? picked;
  const board = chosen || boards.data?.[0]?.deviceId || "";
  const boardName = (id: string) => {
    const one = boards.data?.find((row) => row.deviceId === id);
    return one?.name ?? id;
  };
  const body = { speakerIds, deviceId: board, phrases };
  const preview = useQuery({
    queryKey: ["recording", "assign-preview", board, phrases, speakerIds.join(",")],
    enabled: board !== "" && speakerIds.length > 0,
    retry: false,
    queryFn: () => api<Assigned>("/recording/sessions/assign", { method: "POST", json: { ...body, dryRun: true } }),
  });
  const give = useMutation({
    mutationFn: () => api<Assigned>("/recording/sessions/assign", { method: "POST", json: body }),
    onSuccess: (done) => {
      void cache.invalidateQueries({ queryKey: SAMPLE_KEYS.all });
      notify.done(t("given", { count: done.assigned.length, board: boardName(done.deviceId) }));
      onDone?.();
      onClose();
    },
    onError: shownInline,
  });
  const will = preview.data?.assigned ?? [];
  const left = preview.data?.skipped ?? [];
  const who = (one: AssignPerson) => one.name ?? one.code;

  return (
    <LayerDialog.Root open onOpenChange={(open) => (open ? null : onClose())} dismissDisabled={give.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{given ? t("assignTitle", { count: given.length }) : t("assignHereTitle", { board: boardName(board) })}</LayerDialog.Title>
        <LayerDialog.Description>{t("assignLead")}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            {boards.data && boards.data.length === 0 ? (
              <Banner variant="alert" icon={<WarningCircleIcon weight="fill" />} title={t("noBoards")} description={t("noBoardsHint")} />
            ) : (
              <Select
                label={t("board")}
                value={board}
                disabled={fixedBoard !== undefined}
                onValueChange={(next) => setChosen(String(next ?? ""))}
                items={Object.fromEntries(
                  (boards.data ?? []).map((one) => [one.deviceId, t(one.online ? "boardOnline" : "boardOffline", { board: one.name ?? one.deviceId })]),
                )}
                className="w-full"
              />
            )}
            {given === undefined ? (
              <div className="flex flex-col gap-2">
                <Input label={t("people")} placeholder={t("peopleSearch")} value={typed} onChange={(event) => setTyped(event.target.value)} />
                <div className="flex max-h-56 flex-col gap-1 overflow-y-auto rounded-lg border border-kumo-hairline p-2">
                  {(people.data?.rows ?? []).map((one) => (
                    <Checkbox
                      key={one.id}
                      label={`${one.name ?? one.code} · ${one.code}`}
                      checked={picked.includes(one.id)}
                      onCheckedChange={(on) => setPicked((now) => (on ? [...now, one.id] : now.filter((id) => id !== one.id)))}
                    />
                  ))}
                  {people.data && people.data.rows.length === 0 ? <p className="m-0 p-2 text-sm text-kumo-subtle">{t("peopleNone")}</p> : null}
                </div>
              </div>
            ) : null}
            <Select
              label={t("phrases")}
              value={phrases}
              onValueChange={(next) => setPhrases((next as Phrases | null) ?? "ALL")}
              items={Object.fromEntries(PHRASES.map((one) => [one, t(`phrases_${one}`)]))}
              className="w-full"
            />
            {preview.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(preview.error)} /> : null}
            {preview.data ? (
              <div className="flex flex-col gap-2">
                <p className="m-0 text-pretty">
                  {will.length > 0 ? t("willRecord", { count: will.length, board: boardName(board), phrases: preview.data.phrases }) : t("nobodyGoes")}
                </p>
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
          <LayerDialog.Actions.Primary loading={give.isPending} disabled={will.length === 0 || !board} onClick={() => give.mutate()}>
            {t("give", { count: will.length })}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}
