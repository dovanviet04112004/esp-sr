"use client";

import { Banner, Checkbox, LayerDialog, Radio } from "@cloudflare/kumo";
import { CheckCircleIcon, SpeakerHighIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";

import { numberOf } from "@/components/devices/shared";
import { shownInline, useNotify } from "@/components/ui/notify";
import { StatePill, type Tone } from "@/components/ui/pill";
import { SkeletonLine } from "@/components/ui/skeleton";
import { Link } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { useFault } from "@/lib/fault";
import type { DeviceRow, Page, SetState } from "@/lib/socket";

import type { CommandSetListRow, CommandSetRow } from "./command-editor";

// Sets are few, and so are the boards one send is picked for here; the devices list sends to any number by its filters.
const kShown = 200;
const kFollowMs = 2_000;

/** What stands between one board and a set, as POST /command-sets/:id/check answers it (KEHOACH 10.17). */
interface BoardCheck {
  deviceId: string;
  name: string | null;
  online: boolean;
  ready: boolean;
  unknown: { name: string; label: string; activities: string[] }[];
  emptied: string[];
  release: { id: string; version: string } | null;
  card: boolean | null;
}

interface SetCheck {
  waiting: number;
  failed: string[];
  voiceOn: boolean;
  rows: BoardCheck[];
}

interface Sent {
  sent: string[];
  waiting: string[];
  skipped: { deviceId: string; reason: string }[];
}

/** The sets to pick from, shared by every place that sends one. */
export function useCommandSets(enabled = true) {
  return useQuery({
    queryKey: ["command-sets", "pick"],
    enabled,
    queryFn: () => api<Page<CommandSetListRow>>(`/command-sets?take=${kShown}`),
  });
}

const TONE: Record<SetState, Tone> = { NONE: "idle", BEHIND: "waiting", VOICING: "waiting", SENT: "waiting", RUNNING: "good", REFUSED: "bad" };

/** Where a board stands with its set, down to the clips it still fetches before it changes over (KEHOACH 10.17). */
export function SetStatePill({ state, online, clips }: { state: SetState; online: boolean; clips?: { held: number; wanted: number } | null }) {
  const t = useTranslations("commands");
  const fetching = state === "SENT" && online && clips && clips.held < clips.wanted;
  const words = fetching ? t("setFetching", { held: clips.held, wanted: clips.wanted }) : state === "SENT" && !online ? t("setAway") : t(`setState_${state}`);
  return <StatePill tone={TONE[state]}>{words}</StatePill>;
}

/** The clips a board holds of those its sets name, as its heartbeat counts them. */
export function clipsOf(row: Pick<DeviceRow, "heartbeat">): { held: number; wanted: number } | null {
  const clips = (row.heartbeat?.clips ?? null) as Record<string, unknown> | null;
  const [held, wanted] = [numberOf(clips, "held"), numberOf(clips, "wanted")];
  return held === undefined || wanted === undefined ? null : { held, wanted };
}

function useCheck(setId: string, deviceIds: string[]) {
  return useQuery({
    queryKey: ["command-sets", "check", setId, deviceIds.join(",")],
    enabled: setId !== "" && deviceIds.length > 0,
    queryFn: () => api<SetCheck>(`/command-sets/${setId}/check`, { method: "POST", json: { deviceIds } }),
  });
}

function useSend() {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: ({ setId, deviceIds }: { setId: string; deviceIds: string[] }) => api<Sent>(`/command-sets/${setId}/send`, { method: "POST", json: { deviceIds } }),
    onSettled: () => {
      void cache.invalidateQueries({ queryKey: ["devices"] });
      void cache.invalidateQueries({ queryKey: ["command-sets"] });
      void cache.invalidateQueries({ queryKey: ["activities"] });
    },
    onError: shownInline,
  });
}

/** What one board lacks for the set, each with what it means for whoever wears it; nothing lacking says nothing. */
// A board takes the set when its firmware guides work and its model leaves no picture without an object it knows.
function sendable(board: BoardCheck): boolean {
  return board.ready && board.emptied.length === 0;
}

function Lacks({ board }: { board: BoardCheck }) {
  const t = useTranslations("commands");
  const open = (
    <Link href={`/devices/${board.deviceId}`} className="text-kumo-link hover:underline">
      {t("openBoard")}
    </Link>
  );
  const lines: ReactNode[] = [];
  if (!board.ready) {
    lines.push(
      <span key="firmware" className="text-kumo-danger">
        {t("lackFirmware")} {open}
      </span>,
    );
  }
  if (board.emptied.length > 0) {
    lines.push(
      <span key="emptied" className="text-kumo-danger">
        {t("lackEmptied", { activities: board.emptied.join(", ") })}
      </span>,
    );
  }
  for (const one of board.unknown) {
    lines.push(
      <span key={one.name} className="text-kumo-warning">
        {t("lackObject", { object: one.label, activities: one.activities.join(", ") })}
      </span>,
    );
  }
  if (board.release) {
    lines.push(
      <span key="release">
        {t("betterModel", { version: board.release.version })} {open}
      </span>,
    );
  }
  if (board.card === false) {
    lines.push(
      <span key="card" className="text-kumo-warning">
        {t("lackCard")}
      </span>,
    );
  }
  return lines.length === 0 ? null : <span className="flex flex-col gap-0.5 text-sm text-pretty">{lines}</span>;
}

/** What a send waits for before anything goes down: lines still being read, or one nobody can read as it is worded. */
function VoiceNotes({ check }: { check: SetCheck | undefined }) {
  const t = useTranslations("commands");
  if (!check) {
    return null;
  }
  return (
    <>
      {check.failed.length > 0 ? (
        <Banner
          variant="error"
          icon={<WarningCircleIcon weight="fill" />}
          title={t("voiceFailed", { line: check.failed[0] ?? "", more: check.failed.length - 1 })}
          description={
            <Link href="/voices?state=FAILED" className="text-kumo-link hover:underline">
              {t("voiceMend")}
            </Link>
          }
        />
      ) : null}
      {check.waiting > 0 ? (
        <Banner
          variant={check.voiceOn ? "default" : "alert"}
          icon={<SpeakerHighIcon weight="fill" />}
          title={t("voiceWaiting", { count: check.waiting })}
          description={t(check.voiceOn ? "voiceWaitingHint" : "voiceOffHint")}
        />
      ) : null}
    </>
  );
}

/** The boards a set has just been sent to, each at its step until it says it uses the set: what was pressed and what came of
 *  it are in one place (KEHOACH 10.17). */
function Following({ setId, deviceIds }: { setId: string; deviceIds: string[] }) {
  const t = useTranslations("commands");
  const boards = useQuery({
    queryKey: ["devices", "using", setId],
    queryFn: () => api<Page<DeviceRow>>(`/devices?commandSetId=${setId}&take=${kShown}`),
    refetchInterval: kFollowMs,
  });
  const rows = (boards.data?.rows ?? []).filter((one) => deviceIds.includes(one.deviceId));
  const check = useQuery({
    queryKey: ["command-sets", "check", setId, "following"],
    enabled: rows.some((one) => one.setState === "VOICING"),
    queryFn: () => api<SetCheck>(`/command-sets/${setId}/check`, { method: "POST", json: { deviceIds: deviceIds.slice(0, 1) } }),
    refetchInterval: kFollowMs,
  });
  const held = rows.some((one) => one.setState === "VOICING");
  const done = rows.length > 0 && rows.every((one) => one.setState === "RUNNING");
  return (
    <div className="flex flex-col gap-4">
      {held ? <VoiceNotes check={check.data} /> : null}
      {done ? <Banner icon={<CheckCircleIcon weight="fill" />} title={t("followDone", { count: rows.length })} /> : null}
      {boards.data ? (
        <ul className="m-0 flex max-h-80 list-none flex-col divide-y divide-kumo-hairline overflow-y-auto rounded-lg border border-kumo-hairline p-0">
          {rows.map((one) => (
            <li key={one.deviceId} className="flex min-h-12 items-center justify-between gap-3 px-3 py-2">
              <span className="truncate font-medium">{one.name ?? one.deviceId}</span>
              <SetStatePill state={one.setState} online={one.online} clips={clipsOf(one)} />
            </li>
          ))}
        </ul>
      ) : (
        <SkeletonLine minWidth={40} maxWidth={80} />
      )}
      <p className="m-0 text-sm text-pretty text-kumo-subtle">{t("followHint")}</p>
    </div>
  );
}

/** The dialog both ways of sending share: what is picked and checked, then, once pressed, each board on its way. */
function SendFrame({
  title,
  lead,
  setId,
  ready,
  submit,
  onClose,
  onSent,
  children,
}: {
  title: string;
  lead: string;
  setId: string;
  /** The boards that would take the set. */
  ready: string[];
  submit: string;
  onClose: () => void;
  onSent?: () => void;
  children: ReactNode;
}) {
  const t = useTranslations("commands");
  const common = useTranslations("common");
  const notify = useNotify();
  const faultOf = useFault();
  const send = useSend();
  const gone = send.data ? [...send.data.sent, ...send.data.waiting] : null;
  return (
    <LayerDialog.Root open onOpenChange={(open) => (open ? null : onClose())} dismissDisabled={send.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{title}</LayerDialog.Title>
        <LayerDialog.Description>{gone ? t("followLead") : lead}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            {gone ? <Following setId={setId} deviceIds={gone} /> : children}
            {send.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(send.error)} /> : null}
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={gone ? undefined : common("cancel")}>
          {gone ? (
            <LayerDialog.Actions.Primary onClick={onClose}>{t("followClose")}</LayerDialog.Actions.Primary>
          ) : (
            <LayerDialog.Actions.Primary
              loading={send.isPending}
              disabled={setId === "" || ready.length === 0}
              onClick={() =>
                send.mutate(
                  { setId, deviceIds: ready },
                  {
                    onSuccess: (done) => {
                      onSent?.();
                      if (done.skipped.length > 0) {
                        notify.done(t("sentSkipped", { count: done.skipped.length }));
                      }
                    },
                  },
                )
              }
            >
              {submit}
            </LayerDialog.Actions.Primary>
          )}
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}

/** Pick the set one or many boards are to listen by; the one in use is marked, and each board is checked against the pick
 *  (KEHOACH 10.17). */
export function SendSet({ deviceIds, current, onClose, onSent }: { deviceIds: string[]; current?: string | null; onClose: () => void; onSent?: () => void }) {
  const t = useTranslations("commands");
  const sets = useCommandSets();
  const [picked, setPicked] = useState("");
  const check = useCheck(picked, deviceIds);
  const boards = picked === "" ? [] : (check.data?.rows ?? []);
  const ready = boards.filter(sendable).map((one) => one.deviceId);
  const troubled = boards.filter((one) => !sendable(one) || one.unknown.length > 0 || one.card === false);
  const alone = deviceIds.length === 1;
  return (
    <SendFrame
      title={alone ? t("pickTitle") : t("pickTitleMany", { count: deviceIds.length })}
      lead={t("pickLead")}
      setId={picked}
      ready={ready}
      submit={alone ? t("pickSubmit") : t("send", { count: ready.length })}
      onClose={onClose}
      onSent={onSent}
    >
      {!sets.data ? (
        <SkeletonLine minWidth={40} maxWidth={80} />
      ) : sets.data.rows.length === 0 ? (
        <p className="m-0 text-kumo-subtle">{t("empty")}</p>
      ) : (
        <Radio.Group legend={t("set")} value={picked} onValueChange={(next) => setPicked(String(next))} appearance="card" className="max-h-80 overflow-y-auto">
          {sets.data.rows.map((one) => (
            <Radio.Item
              key={one.id}
              value={one.id}
              label={one.id === current ? t("setUsed", { name: one.name }) : one.name}
              description={`${one.kind === "ACTIVITIES" ? t("holdsWork", { count: one.activityCount }) : t("holdsCommands", { count: one.commandCount })}: ${one.phrases.join(", ")}`}
            />
          ))}
        </Radio.Group>
      )}
      <VoiceNotes check={check.data} />
      {troubled.length > 0 ? (
        <ul className="m-0 flex max-h-60 list-none flex-col gap-3 overflow-y-auto p-0">
          {troubled.map((one) => (
            <li key={one.deviceId} className="flex flex-col gap-0.5">
              {alone ? null : <span className="font-medium">{one.name ?? one.deviceId}</span>}
              <Lacks board={one} />
            </li>
          ))}
        </ul>
      ) : null}
    </SendFrame>
  );
}

/** Send one set to boards picked here: each says what it listens by now and whether it can take this set, and those that use
 *  the set without its latest edit come ticked (KEHOACH 10.17). */
export function SendToBoards({ set, onClose }: { set: Pick<CommandSetRow, "id" | "name">; onClose: () => void }) {
  const t = useTranslations("commands");
  const boards = useQuery({ queryKey: ["devices", "send-to"], queryFn: () => api<Page<DeviceRow>>(`/devices?take=${kShown}`) });
  const rows = (boards.data?.rows ?? []).filter((one) => one.status === "ACTIVE" && one.features.includes("voice"));
  const check = useCheck(
    set.id,
    rows.map((one) => one.deviceId),
  );
  const checks = new Map((check.data?.rows ?? []).map((one) => [one.deviceId, one]));
  const able = rows.filter((one) => {
    const held = checks.get(one.deviceId);
    return held !== undefined && sendable(held);
  });
  const behind = able.filter((one) => one.commandSet?.id === set.id && one.setState === "BEHIND");
  const [own, setOwn] = useState<string[] | null>(null);
  const picked = own ?? (behind.length > 0 ? behind : able.length === 1 ? able : []).map((one) => one.deviceId);
  const now = (row: DeviceRow) => {
    if (!row.commandSet) {
      return t("nowNone");
    }
    return row.commandSet.id === set.id ? t(row.setState === "BEHIND" ? "nowOld" : "nowThis") : t("nowOther", { name: row.commandSet.name });
  };
  return (
    <SendFrame
      title={t("sendSetTitle", { name: set.name })}
      lead={t("sendLead")}
      setId={set.id}
      ready={picked}
      submit={picked.length === 0 ? t("sendPickOne") : t("send", { count: picked.length })}
      onClose={onClose}
    >
      {!boards.data || (rows.length > 0 && !check.data) ? (
        <SkeletonLine minWidth={40} maxWidth={80} />
      ) : rows.length === 0 ? (
        <p className="m-0 text-kumo-subtle">{t("sendNoBoards")}</p>
      ) : (
        <ul className="m-0 flex max-h-96 list-none flex-col divide-y divide-kumo-hairline overflow-y-auto rounded-lg border border-kumo-hairline p-0">
          {rows.map((row) => {
            const held = checks.get(row.deviceId);
            const on = picked.includes(row.deviceId);
            return (
              <li key={row.deviceId} className="flex items-start gap-3 px-3 py-3">
                <Checkbox
                  className="mt-0.5"
                  checked={on}
                  disabled={!held || !sendable(held)}
                  aria-label={row.name ?? row.deviceId}
                  onCheckedChange={() => setOwn(on ? picked.filter((id) => id !== row.deviceId) : [...picked, row.deviceId])}
                />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="truncate font-medium">{row.name ?? row.deviceId}</span>
                    {row.online ? null : <StatePill>{t("offline")}</StatePill>}
                  </span>
                  <span className="text-sm text-kumo-subtle">{now(row)}</span>
                  {held ? <Lacks board={held} /> : null}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <VoiceNotes check={check.data} />
    </SendFrame>
  );
}
