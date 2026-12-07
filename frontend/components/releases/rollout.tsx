"use client";

import { Banner, Button, LayerDialog, Loader } from "@cloudflare/kumo";
import { ArrowsClockwiseIcon, CheckCircleIcon, NotepadIcon, WarningCircleIcon, WarningIcon } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";

import { BoardCard } from "@/components/devices/device-cards";
import { CHIP_NAME } from "@/components/devices/shared";
import type { ReleaseKind } from "@/components/releases/shared";
import { useNotify } from "@/components/ui/notify";
import { AsideCard, DeskOnlyLine, useDeskOnly, usePhone } from "@/components/ui/page";
import { SkeletonLine } from "@/components/ui/skeleton";
import { Link } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { useCodeWords } from "@/lib/fault";
import { DEVICE_KEYS, ROLLOUT_KEYS, type DeviceDetail } from "@/lib/socket";

export type RolloutState = "DONE" | "WAITING" | "EXPIRED" | "UPDATING" | "ROLLED_BACK" | "FAILED" | "INTERRUPTED";

export interface ReleaseBrief {
  id: string;
  kind: ReleaseKind;
  version: string;
}

interface NotedRelease extends ReleaseBrief {
  note: string | null;
}

/** A board's newest offer as the api states it from the board's reports (KEHOACH 10.10). */
interface Offer {
  release: ReleaseBrief;
  state: RolloutState;
  /** lastOtaResult of a failed attempt, or of the previous try while the board is in the recovery app. */
  reason: string | null;
  busy: boolean;
  offeredAt: string;
}

/** One chip and board that has releases: its newest of each kind, and how its boards stand against them. */
interface FleetTarget {
  chip: string;
  board: string;
  firmware: NotedRelease | null;
  models: NotedRelease | null;
  vision: NotedRelease | null;
  behind: number;
  updating: number;
  offline: number;
  blocked: number;
  behindBoards: { deviceId: string; name: string | null; step: ReleaseBrief }[];
}

interface BoardUpdate {
  enabled: boolean;
  offer: Offer | null;
  /** The step an Update press still holds after the offer. */
  next: ReleaseBrief | null;
  newest: { release: ReleaseBrief; note: string | null; refusal: string | null }[];
}

interface OfferResult {
  offered: string[];
  refused: { deviceId: string; code: string }[];
}

const RUNNING = "RELEASE_ALREADY_RUNNING";

function useTargetName(): (chip: string, board: string) => string {
  const r = useTranslations("releases");
  return (chip, board) => `${CHIP_NAME[chip] ?? chip} · ${r("boardLabel", { board })}`;
}

function usePartName(): (release: ReleaseBrief) => string {
  const r = useTranslations("releases");
  return (release) => `${r(`kind_${release.kind}`)} ${release.version}`;
}

/** What a failed attempt's lastOtaResult means, in a few words. */
function useOtaReason(): (code: string) => string {
  const t = useTranslations("rollouts");
  return (code) => (t.has(`ota_${code}` as never) ? t(`ota_${code}` as never) : code);
}

/** Why a board may not be offered a release now, in a few words. */
export function useRefusalWord(): (code: string) => string {
  const t = useTranslations("rollouts");
  return (code) => (t.has(`refusal_${code}` as never) ? t(`refusal_${code}` as never) : code);
}

/** Offers end in one notice: how many boards took it, and the first refusal's reason when some did not. */
function useOfferNotice(): (result: OfferResult) => void {
  const t = useTranslations("rollouts");
  const notify = useNotify();
  const words = useCodeWords();
  const cache = useQueryClient();
  return (result) => {
    void cache.invalidateQueries({ queryKey: ROLLOUT_KEYS.all });
    void cache.invalidateQueries({ queryKey: DEVICE_KEYS.lists });
    void cache.invalidateQueries({ queryKey: DEVICE_KEYS.counts });
    if (result.offered.length === 0) {
      notify.failed(words(result.refused[0]?.code ?? ""));
      return;
    }
    const rest = result.refused.length > 0 ? t("offerSomeRefused", { count: result.refused.length, reason: words(result.refused[0].code) }) : undefined;
    notify.done(t("offerSent", { count: result.offered.length }), rest);
  };
}

/** The notes of the given releases under their names, in a dialog. */
function NotesDialog({ releases, onClose }: { releases: NotedRelease[] | null; onClose: () => void }) {
  const t = useTranslations("rollouts");
  const common = useTranslations("common");
  const partName = usePartName();
  return (
    <LayerDialog.Root open={releases !== null} onOpenChange={(open) => (open ? null : onClose())}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("notesTitle")}</LayerDialog.Title>
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            {(releases ?? []).map((one) => (
              <section key={one.id} className="flex flex-col gap-1">
                <Link href={`/releases/${one.id}`} className="font-medium hover:text-kumo-link hover:underline">
                  {partName(one)}
                </Link>
                <p className={one.note ? "m-0 text-pretty" : "m-0 text-kumo-subtle"}>{one.note ?? t("notesEmpty")}</p>
              </section>
            ))}
          </div>
        </LayerDialog.Body>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}

/** The first note the releases carry, and the button that opens all of them; nothing while none has a note. */
function NotesSummary({ releases }: { releases: NotedRelease[] }) {
  const t = useTranslations("rollouts");
  const [reading, setReading] = useState(false);
  const first = releases.find((one) => one.note)?.note;
  if (!first) {
    return null;
  }
  return (
    <span className="flex flex-col items-start gap-1">
      <span className="line-clamp-2 text-sm text-pretty text-kumo-subtle">{first}</span>
      <Button variant="ghost" size="sm" icon={NotepadIcon} className="-ms-2" onClick={() => setReading(true)}>
        {t("notesOpen")}
      </Button>
      <NotesDialog releases={reading ? releases : null} onClose={() => setReading(false)} />
    </span>
  );
}

function useFleet(groupId?: string) {
  return useQuery({
    queryKey: [...ROLLOUT_KEYS.fleet, groupId ?? ""],
    queryFn: () => api<FleetTarget[]>(groupId ? `/rollouts/fleet?groupId=${groupId}` : "/rollouts/fleet"),
  });
}

/** The device list's Bản mới nhất card, as face attendance's kiosk list holds it: the newest of each chip and board, how
 *  many boards run something older, and one button for the whole fleet; with the list filtered to a group, for that
 *  group's boards alone (KEHOACH 10.10). */
export function LatestReleasesCard({ group }: { group?: { id: string; name: string } }) {
  const t = useTranslations("rollouts");
  const r = useTranslations("releases");
  const common = useTranslations("common");
  const targetName = useTargetName();
  const partName = usePartName();
  const notice = useOfferNotice();
  const notify = useNotify();
  const fleet = useFleet(group?.id);
  const phone = usePhone();
  const [asking, setAsking] = useState(false);
  const targets = fleet.data ?? [];
  const sum = (pick: (one: FleetTarget) => number) => targets.reduce((total, one) => total + pick(one), 0);
  const behind = sum((one) => one.behind);
  const updating = sum((one) => one.updating);
  const offline = sum((one) => one.offline);
  const blocked = sum((one) => one.blocked);
  const named = targets.flatMap((one) => one.behindBoards);
  const parts = (one: FleetTarget) => [one.firmware, one.models, one.vision].filter((part): part is NotedRelease => part !== null);
  const newest = targets.flatMap(parts);
  const go = useMutation({
    mutationFn: () => api<OfferResult>("/rollouts/update", { method: "POST", json: group ? { groupId: group.id } : {} }),
    onSuccess: (result) => {
      notice(result);
      setAsking(false);
    },
    onError: notify.failed,
  });
  const standing = [
    behind > 0 || updating + offline + blocked === 0 ? t("standBehind", { count: behind }) : null,
    updating > 0 ? t("standUpdating", { count: updating }) : null,
    offline > 0 ? t("standOffline", { count: offline }) : null,
    blocked > 0 ? t("standBlocked", { count: blocked }) : null,
  ].filter(Boolean);
  const pressLabel = group ? t("updateGroup", { count: behind }) : t("updateAll", { count: behind });

  return (
    <AsideCard
      title={t("latestTitle")}
      action={
        <Link href="/releases" className="text-sm font-normal text-kumo-link hover:underline">
          {t("latestAll")}
        </Link>
      }
    >
      {group ? <p className="m-0 mb-2 text-sm text-pretty text-kumo-subtle">{t("latestOfGroup", { name: group.name })}</p> : null}
      {!fleet.data ? (
        <SkeletonLine minWidth={40} maxWidth={80} />
      ) : targets.length === 0 ? (
        <p className="m-0 text-pretty text-kumo-subtle">{group ? t("latestGroupEmpty") : t("latestEmpty")}</p>
      ) : (
        <div className="flex flex-col gap-3">
          {targets.map((one) => (
            <div key={`${one.chip}-${one.board}`} className="flex flex-col gap-1">
              <span className="text-sm text-kumo-subtle">{targetName(one.chip, one.board)}</span>
              <ul className="m-0 flex list-none flex-col p-0">
                {parts(one).map((part) => (
                  <li key={part.id}>
                    <Link href={`/releases/${part.id}`} className="-mx-2 flex min-h-8 items-baseline justify-between gap-3 rounded-md px-2 hover:bg-kumo-tint">
                      <span className="font-medium">{r(`kind_${part.kind}`)}</span>
                      <span className="font-mono text-sm">{part.version}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          <span className="text-sm text-pretty text-kumo-subtle">{standing.join(" · ")}</span>
          <NotesSummary releases={newest} />
          {behind > 0 && phone ? <DeskOnlyLine>{t("fleetDeskOnly")}</DeskOnlyLine> : null}
          {behind > 0 && !phone ? (
            <Button variant="secondary" size="sm" icon={ArrowsClockwiseIcon} className="self-start" onClick={() => setAsking(true)}>
              {pressLabel}
            </Button>
          ) : null}
        </div>
      )}
      <LayerDialog.Alert open={asking} onOpenChange={(open) => (open ? null : setAsking(false))} dismissDisabled={go.isPending}>
        <LayerDialog.Content closeLabel={common("close")}>
          <LayerDialog.Title>{group ? t("updateGroupTitle", { name: group.name }) : t("updateAllTitle")}</LayerDialog.Title>
          <LayerDialog.Description>{t("updateAllAsk", { count: behind })}</LayerDialog.Description>
          <LayerDialog.Body>
            <div className="flex flex-col gap-3">
              <ul className="m-0 flex max-h-64 list-none flex-col overflow-y-auto p-0">
                {named.map((one) => (
                  <li key={one.deviceId} className="flex items-baseline justify-between gap-3 border-b border-kumo-hairline py-1.5 last:border-0">
                    <span className={one.name ? "min-w-0 truncate" : "min-w-0 truncate font-mono"}>{one.name ?? one.deviceId}</span>
                    <span className="shrink-0 text-sm text-kumo-subtle">{partName(one.step)}</span>
                  </li>
                ))}
              </ul>
              {behind > named.length ? <p className="m-0 text-sm text-kumo-subtle">{t("updateMore", { count: behind - named.length })}</p> : null}
              {offline > 0 ? <p className="m-0 text-sm text-pretty text-kumo-subtle">{t("updateOffline", { count: offline })}</p> : null}
            </div>
          </LayerDialog.Body>
          <LayerDialog.Actions dismissLabel={common("cancel")}>
            <LayerDialog.Actions.Primary loading={go.isPending} onClick={() => go.mutate()}>
              {pressLabel}
            </LayerDialog.Actions.Primary>
          </LayerDialog.Actions>
        </LayerDialog.Content>
      </LayerDialog.Alert>
    </AsideCard>
  );
}

/** The sentence about a board's newest offer, from waiting on it to how it ended. */
function useOfferSentence(): (offer: Offer) => string {
  const t = useTranslations("rollouts");
  const r = useTranslations("releases");
  const format = useFormatter();
  const reasonOf = useOtaReason();
  return (offer) => {
    const what = { kind: r(`kind_${offer.release.kind}`), version: offer.release.version };
    const at = format.dateTime(new Date(offer.offeredAt), { dateStyle: "short", timeStyle: "short" });
    switch (offer.state) {
      case "WAITING":
        return offer.busy ? t("sayWaitingBusy", { ...what, at }) : t("sayWaitingStalled", { ...what, at });
      case "UPDATING":
        return offer.reason ? t("sayUpdatingAgain", { ...what, reason: reasonOf(offer.reason) }) : t("sayUpdating", what);
      case "FAILED":
        return t("sayFailed", { ...what, reason: reasonOf(offer.reason ?? "") });
      default:
        return t(`say${offer.state}`, what);
    }
  };
}

/** A board's Cập nhật card, as face attendance's kiosk page holds it: whether a newer release waits, the one button that
 *  brings the board onto all of it, and how the newest offer stands (KEHOACH 10.10). */
export function BoardUpdateCard({ device }: { device: DeviceDetail }) {
  const t = useTranslations("rollouts");
  const partName = usePartName();
  const refusalWord = useRefusalWord();
  const sentence = useOfferSentence();
  const notice = useOfferNotice();
  const notify = useNotify();
  const update = useQuery({
    queryKey: ROLLOUT_KEYS.board(device.deviceId),
    queryFn: () => api<BoardUpdate>(`/rollouts/${device.deviceId}`),
  });
  const go = useMutation({
    mutationFn: () => api<OfferResult>(`/rollouts/${device.deviceId}/update`, { method: "POST" }),
    onSuccess: notice,
    onError: notify.failed,
  });
  const held = update.data;
  const waiting = (held?.newest ?? []).filter((one) => one.refusal !== RUNNING);
  const offer = held?.offer ?? null;
  const going = offer !== null && (offer.state === "UPDATING" || (offer.state === "WAITING" && offer.busy));
  const blocked = waiting[0]?.refusal && waiting[0].refusal !== "OTA_IN_PROGRESS" && waiting[0].refusal !== "DEVICE_OFFLINE" ? waiting[0].refusal : null;
  const again = offer !== null && offer.state !== "DONE" && waiting.some((one) => one.release.id === offer.release.id);
  const label = going
    ? t("boardUpdating")
    : !device.online
      ? t("boardOffline")
      : again
        ? t("boardRetry")
        : t("boardUpdate");

  const broke = offer?.state === "FAILED" || offer?.state === "ROLLED_BACK";
  // Only when there is something to do: a board on the newest release shows its versions in Thông tin (KEHOACH 10.12).
  if (!held || (waiting.length === 0 && !going && !broke)) {
    return null;
  }
  let body: ReactNode = null;
  if (waiting.length > 0) {
    body = (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="flex min-w-0 grow basis-60 flex-col gap-1">
          <span>{t("boardNewer", { parts: waiting.map((one) => partName(one.release)).join(" · ") })}</span>
          <NotesSummary releases={waiting.map((one) => ({ ...one.release, note: one.note }))} />
          {!held.enabled ? <span className="text-sm text-pretty text-kumo-subtle">{t("boardOff")}</span> : null}
          {blocked ? <span className="text-sm text-pretty text-kumo-subtle">{refusalWord(blocked)}</span> : null}
        </span>
        <Button
          variant="secondary"
          icon={ArrowsClockwiseIcon}
          loading={go.isPending}
          disabled={!held.enabled || going || !device.online || blocked !== null}
          onClick={() => go.mutate()}
        >
          {label}
        </Button>
      </div>
    );
  }

  const told = offer ? [sentence(offer), held?.next && going ? t("boardNext", { kind: partName(held.next) }) : null].filter(Boolean).join(" ") : null;
  const summary = going
    ? t("boardUpdating")
    : broke
      ? t("boardBroke")
      : t("boardNewer", { parts: waiting.map((one) => partName(one.release)).join(" · ") });
  return (
    <BoardCard title={t("boardTitle")} summary={summary} section="update">
      <div className="flex flex-col gap-4">
        <p className="m-0 text-pretty text-kumo-subtle">{t("boardLead")}</p>
        {body}
        {offer && told ? (
          <Banner
            variant={broke ? "error" : going || offer.state === "DONE" ? "default" : "alert"}
            icon={
              broke ? (
                <WarningCircleIcon weight="fill" />
              ) : going ? (
                <Loader size="sm" />
              ) : offer.state === "DONE" ? (
                <CheckCircleIcon weight="fill" />
              ) : (
                <WarningIcon weight="fill" />
              )
            }
            description={told}
            className="text-pretty"
          />
        ) : null}
      </div>
    </BoardCard>
  );
}

/** A release's count of boards that may take it now, for its page's button (KEHOACH 10.12). */
export function useReleaseBoards(releaseId: string) {
  return useQuery({
    queryKey: ROLLOUT_KEYS.ofRelease(releaseId),
    queryFn: () => api<{ offerable: number }>(`/releases/${releaseId}/boards/counts`),
  });
}

/** Offer one release to every board of its chip and board that may take it now, after a question naming the count. */
export function OfferAllButton({ releaseId, version, count }: { releaseId: string; version: string; count: number }) {
  const t = useTranslations("rollouts");
  const common = useTranslations("common");
  const notify = useNotify();
  const notice = useOfferNotice();
  const [asking, setAsking] = useState(false);
  const deskOnly = useDeskOnly(t("offerAllTitle", { version }), t("fleetDeskOnly"));
  const go = useMutation({
    mutationFn: () => api<OfferResult>(`/releases/${releaseId}/offer-all`, { method: "POST" }),
    onSuccess: (result) => {
      notice(result);
      setAsking(false);
    },
    onError: notify.failed,
  });
  return (
    <>
      <Button variant="primary" icon={ArrowsClockwiseIcon} onClick={() => deskOnly.run(() => setAsking(true))}>
        {t("offerAllButton", { count })}
      </Button>
      {deskOnly.sheet}
      <LayerDialog.Alert open={asking} onOpenChange={(open) => (open ? null : setAsking(false))} dismissDisabled={go.isPending}>
        <LayerDialog.Content closeLabel={common("close")}>
          <LayerDialog.Title>{t("offerAllTitle", { version })}</LayerDialog.Title>
          <LayerDialog.Description>{t("offerAllAsk", { count, version })}</LayerDialog.Description>
          <LayerDialog.Body>
            <p className="m-0 text-sm text-pretty text-kumo-subtle">{t("offerAllNote")}</p>
          </LayerDialog.Body>
          <LayerDialog.Actions dismissLabel={common("cancel")}>
            <LayerDialog.Actions.Primary loading={go.isPending} onClick={() => go.mutate()}>
              {t("offerAllButton", { count })}
            </LayerDialog.Actions.Primary>
          </LayerDialog.Actions>
        </LayerDialog.Content>
      </LayerDialog.Alert>
    </>
  );
}
