"use client";

import { Banner, Checkbox, LayerDialog, Select } from "@cloudflare/kumo";
import { SpeakerHighIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";

import { shownInline, useNotify } from "@/components/ui/notify";
import { StatePill } from "@/components/ui/pill";
import { SkeletonLine } from "@/components/ui/skeleton";
import { Link } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { useFault } from "@/lib/fault";
import type { DeviceRow, Page } from "@/lib/socket";

import type { CommandSetRow } from "./command-editor";

// Sets are few; the picker opens with all of them up to the api's largest page.
const kSetsShown = 200;
const kBoardsShown = 200;

/** What stands between one board and a set, as POST /command-sets/:id/check answers it (KEHOACH 10.17). */
interface BoardCheck {
  deviceId: string;
  name: string | null;
  online: boolean;
  ready: boolean;
  unknown: { name: string; label: string; activities: string[] }[];
  release: { id: string; version: string } | null;
  card: boolean | null;
}

interface SetCheck {
  waiting: number;
  rows: BoardCheck[];
}

interface Sent {
  sent: string[];
  skipped: { deviceId: string; reason: string }[];
}

/** The sets to pick from, shared by every place that sends one. */
export function useCommandSets(enabled = true) {
  return useQuery({
    queryKey: ["command-sets", "pick"],
    enabled,
    queryFn: () => api<Page<CommandSetRow>>(`/command-sets?take=${kSetsShown}`),
  });
}

function useCheck(setId: string, deviceIds: string[]) {
  return useQuery({
    queryKey: ["command-sets", "check", setId, deviceIds.join(",")],
    enabled: setId !== "" && deviceIds.length > 0,
    queryFn: () => api<SetCheck>(`/command-sets/${setId}/check`, { method: "POST", json: { deviceIds } }),
    placeholderData: keepPreviousData,
  });
}

/** What one board still lacks for the set, each with what it means for whoever wears it; nothing lacking says so. */
function Readiness({ board }: { board: BoardCheck }) {
  const t = useTranslations("commands");
  const lines: ReactNode[] = [];
  if (!board.ready) {
    lines.push(
      <span key="firmware" className="text-kumo-danger">
        {t("lackFirmware")}{" "}
        <Link href={`/devices/${board.deviceId}`} className="text-kumo-link hover:underline">
          {t("openBoard")}
        </Link>
      </span>,
    );
  }
  for (const one of board.unknown) {
    lines.push(
      <span key={one.name} className="text-kumo-danger">
        {t("lackObject", { object: one.label, activities: one.activities.join(", ") })}
      </span>,
    );
  }
  if (board.release) {
    lines.push(
      <span key="release">
        {t("betterModel", { version: board.release.version })}{" "}
        <Link href={`/devices/${board.deviceId}`} className="text-kumo-link hover:underline">
          {t("openBoard")}
        </Link>
      </span>,
    );
  }
  if (board.card === false) {
    lines.push(
      <span key="card" className="text-kumo-danger">
        {t("lackCard")}
      </span>,
    );
  }
  return lines.length === 0 ? null : <span className="flex flex-col gap-0.5 text-sm text-pretty">{lines}</span>;
}

/** One board in the dialog, its name a label or a box to tick: whether it is there to take the set now, and what it lacks. */
function BoardLine({ name, online, check }: { name: ReactNode; online: boolean; check?: BoardCheck }) {
  const t = useTranslations("commands");
  const fine = check !== undefined && check.ready && check.unknown.length === 0 && check.card !== false;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        {name}
        {!online ? <StatePill tone="idle">{t("checkOffline")}</StatePill> : null}
        {fine ? <StatePill tone="good">{t("checkReady")}</StatePill> : check && !check.ready ? <StatePill tone="bad">{t("checkBlocked")}</StatePill> : null}
      </div>
      {check ? <Readiness board={check} /> : null}
    </div>
  );
}

function useSend(setId: string, deviceIds: string[], onSent: () => void) {
  const t = useTranslations("commands");
  const cache = useQueryClient();
  const notify = useNotify();
  return useMutation({
    mutationFn: () => api<Sent>(`/command-sets/${setId}/send`, { method: "POST", json: { deviceIds } }),
    onSuccess: (done) => {
      void cache.invalidateQueries({ queryKey: ["devices"] });
      void cache.invalidateQueries({ queryKey: ["command-sets"] });
      void cache.invalidateQueries({ queryKey: ["activities"] });
      notify.done(t("sent", { count: done.sent.length }), done.skipped.length > 0 ? t("sentSkipped", { count: done.skipped.length }) : t("sentHint"));
      onSent();
    },
    onError: shownInline,
  });
}

/** The dialog both ways of sending share: what is checked, what is wrong, and the one button. */
function SendFrame({
  title,
  children,
  check,
  ready,
  send,
  onClose,
}: {
  title: string;
  children: ReactNode;
  check: SetCheck | undefined;
  /** How many boards would take the set. */
  ready: number;
  send: ReturnType<typeof useSend>;
  onClose: () => void;
}) {
  const t = useTranslations("commands");
  const common = useTranslations("common");
  const faultOf = useFault();
  return (
    <LayerDialog.Root open onOpenChange={(open) => (open ? null : onClose())} dismissDisabled={send.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{title}</LayerDialog.Title>
        <LayerDialog.Description>{t("sendLead")}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            {children}
            {check && check.waiting > 0 ? (
              <Banner icon={<SpeakerHighIcon weight="fill" />} title={t("checkVoice", { count: check.waiting })} description={t("checkVoiceHint")} />
            ) : null}
            {send.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(send.error)} /> : null}
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary loading={send.isPending} disabled={ready === 0} onClick={() => send.mutate()}>
            {t("send", { count: ready })}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}

/** Pick a set and send it to the boards given, each checked first: the set takes the place of the one it has (KEHOACH 10.17). */
export function SendSet({
  deviceIds,
  current,
  open,
  onOpenChange,
  onDone,
}: {
  deviceIds: string[];
  current?: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone?: () => void;
}) {
  const t = useTranslations("commands");
  const sets = useCommandSets(open);
  const [picked, setPicked] = useState(current ?? "");
  const chosen = picked || sets.data?.rows[0]?.id || "";
  const check = useCheck(chosen, deviceIds);
  const send = useSend(chosen, deviceIds, () => {
    onDone?.();
    onOpenChange(false);
  });
  const blocked = (check.data?.rows ?? []).filter((one) => !one.ready).length;
  return open ? (
    <SendFrame title={t("sendTitle", { count: deviceIds.length })} check={check.data} ready={chosen ? deviceIds.length - blocked : 0} send={send} onClose={() => onOpenChange(false)}>
      <Select
        label={t("set")}
        value={chosen}
        onValueChange={(next) => setPicked(String(next ?? ""))}
        items={Object.fromEntries(
          (sets.data?.rows ?? []).map((one) => [
            one.id,
            one.kind === "ACTIVITIES" ? t("setChoiceWork", { name: one.name, count: one.activityCount }) : t("setChoice", { name: one.name, count: one.commandCount }),
          ]),
        )}
        className="w-full"
      />
      {check.data ? (
        <ul className="m-0 flex max-h-72 list-none flex-col gap-3 overflow-y-auto p-0">
          {check.data.rows.map((one) => (
            <li key={one.deviceId}>
              <BoardLine name={<span className="font-medium">{one.name ?? one.deviceId}</span>} online={one.online} check={one} />
            </li>
          ))}
        </ul>
      ) : (
        <SkeletonLine minWidth={40} maxWidth={80} />
      )}
    </SendFrame>
  ) : null;
}

/** Send one set to boards picked here; those that use it and lack its latest edit come ticked (KEHOACH 10.17). */
export function SendToBoards({ set, onClose }: { set: Pick<CommandSetRow, "id" | "name">; onClose: () => void }) {
  const t = useTranslations("commands");
  const boards = useQuery({ queryKey: ["devices", "send-to"], queryFn: () => api<Page<DeviceRow>>(`/devices?take=${kBoardsShown}`) });
  const rows = (boards.data?.rows ?? []).filter((one) => one.status === "ACTIVE" && one.features.includes("voice"));
  const [picked, setPicked] = useState<string[] | null>(null);
  const behind = rows.filter((one) => one.commandSet?.id === set.id && one.setState !== "RUNNING").map((one) => one.deviceId);
  const only = rows.length === 1 ? rows.map((one) => one.deviceId) : behind;
  const chosen = picked ?? only;
  const check = useCheck(set.id, chosen);
  const send = useSend(set.id, chosen, onClose);
  const checked = new Map((check.data?.rows ?? []).map((one) => [one.deviceId, one]));
  const ready = chosen.filter((id) => checked.get(id)?.ready !== false).length;
  return (
    <SendFrame title={t("sendSetTitle", { name: set.name })} check={check.data} ready={ready} send={send} onClose={onClose}>
      {boards.isPending ? (
        <SkeletonLine minWidth={40} maxWidth={80} />
      ) : rows.length === 0 ? (
        <p className="m-0 text-kumo-subtle">{t("sendNoBoards")}</p>
      ) : (
        <Checkbox.Group legend={t("sendPick")} value={chosen} onValueChange={setPicked} className="max-h-80 overflow-y-auto">
          {rows.map((one) => (
            <BoardLine
              key={one.deviceId}
              name={<Checkbox.Item value={one.deviceId} label={one.name ?? one.deviceId} />}
              online={one.online}
              check={chosen.includes(one.deviceId) ? checked.get(one.deviceId) : undefined}
            />
          ))}
        </Checkbox.Group>
      )}
    </SendFrame>
  );
}
