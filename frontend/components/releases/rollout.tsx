"use client";

import { Banner, Button, LayerCard, LayerDialog, Loader, Meter } from "@cloudflare/kumo";
import { ArrowsClockwiseIcon, CaretRightIcon, CheckCircleIcon, WarningCircleIcon, WarningIcon } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";

import { CHIP_NAME } from "@/components/devices/shared";
import type { ReleaseKind } from "@/components/releases/shared";
import { useNotify } from "@/components/ui/notify";
import { AllClear, AsideCard, HomeCard } from "@/components/ui/page";
import { StatePill, type Tone } from "@/components/ui/pill";
import { SkeletonLine } from "@/components/ui/skeleton";
import { Link } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { cn } from "@/lib/cn";
import { useCodeWords } from "@/lib/fault";
import { ROLLOUT_KEYS } from "@/lib/socket";

export const ROLLOUT_STATES = ["DONE", "WAITING", "EXPIRED", "UPDATING", "ROLLED_BACK", "FAILED", "INTERRUPTED"] as const;
export type RolloutState = (typeof ROLLOUT_STATES)[number];
export const ROLLOUT_SHOWS = ["active", "done", "failed"] as const;

export interface ReleaseBrief {
  id: string;
  kind: ReleaseKind;
  version: string;
}

/** A board's newest offer as the api states it from the board's reports (KEHOACH 10.10). */
export interface Offer {
  release: ReleaseBrief;
  state: RolloutState;
  /** lastOtaResult of a failed attempt, or of the previous try while the board is in the recovery app. */
  reason: string | null;
  busy: boolean;
  offeredAt: string;
  offeredBy: { id: string; name: string } | null;
  linkExpiresAt: string;
}

export interface RolloutRow {
  deviceId: string;
  name: string | null;
  online: boolean;
  fwVersion: string | null;
  modelsVersion: string | null;
  chip: string | null;
  board: string | null;
  offer: Offer;
}

/** One chip and board that has releases, and how its boards stand against its newest ones. */
export interface FleetTarget {
  chip: string;
  board: string;
  firmware: ReleaseBrief | null;
  models: ReleaseBrief | null;
  vision: ReleaseBrief | null;
  boards: number;
  current: number;
  behind: number;
  updating: number;
  offline: number;
  blocked: number;
  failed: number;
  behindBoards: { deviceId: string; name: string | null; step: ReleaseBrief }[];
}

interface BoardUpdate {
  enabled: boolean;
  offer: Offer | null;
  newest: { release: ReleaseBrief; createdAt: string; note: string | null; refusal: string | null }[];
}

interface OfferResult {
  offered: string[];
  refused: { deviceId: string; code: string }[];
}

const TONE: Record<RolloutState, Tone> = {
  DONE: "good",
  WAITING: "waiting",
  UPDATING: "waiting",
  EXPIRED: "idle",
  INTERRUPTED: "idle",
  ROLLED_BACK: "bad",
  FAILED: "bad",
};
const RUNNING = "RELEASE_ALREADY_RUNNING";
const kPercent = 100;

/** An offer's state as a word and a tone (KEHOACH 10.12 rule 2). */
export function OfferPill({ offer }: { offer: Offer }) {
  const t = useTranslations("rollouts");
  return <StatePill tone={TONE[offer.state]}>{t(`state_${offer.state}`)}</StatePill>;
}

/** What a failed attempt's lastOtaResult means, in a few words. */
export function useOtaReason(): (code: string) => string {
  const t = useTranslations("rollouts");
  return (code) => (t.has(`ota_${code}` as never) ? t(`ota_${code}` as never) : code);
}

/** Why a board may not be offered a release now, in a few words. */
export function useRefusalWord(): (code: string) => string {
  const t = useTranslations("rollouts");
  return (code) => (t.has(`refusal_${code}` as never) ? t(`refusal_${code}` as never) : code);
}

/** A board as a table cell: its name, its id under it, or the id alone. */
export function BoardCell({ name, deviceId }: { name: string | null; deviceId: string }) {
  return (
    <span className="flex min-w-0 flex-col">
      <span className={name ? "truncate font-medium" : "truncate font-mono font-medium"}>{name ?? deviceId}</span>
      {name ? <span className="truncate font-mono text-sm text-kumo-subtle">{deviceId}</span> : null}
    </span>
  );
}

function targetName(chip: string, board: string, boardLabel: (board: string) => string): string {
  return `${CHIP_NAME[chip] ?? chip} · ${boardLabel(board)}`;
}

/** Offers end in one notice: how many boards took it, and the first refusal's reason when some did not. */
function useOfferNotice(): (result: OfferResult) => void {
  const t = useTranslations("rollouts");
  const notify = useNotify();
  const words = useCodeWords();
  const cache = useQueryClient();
  return (result) => {
    void cache.invalidateQueries({ queryKey: ROLLOUT_KEYS.all });
    if (result.offered.length === 0) {
      notify.failed(words(result.refused[0]?.code ?? ""));
      return;
    }
    const rest = result.refused.length > 0 ? t("offerSomeRefused", { count: result.refused.length, reason: words(result.refused[0].code) }) : undefined;
    notify.done(t("offerSent", { count: result.offered.length }), rest);
  };
}

export function useFleet() {
  return useQuery({ queryKey: ROLLOUT_KEYS.fleet, queryFn: () => api<FleetTarget[]>("/rollouts/fleet") });
}

/** The question before a whole target moves on: what it gets and which boards, a few named (KEHOACH 10.10). */
function UpdateTargetDialog({ target, onClose }: { target: FleetTarget; onClose: () => void }) {
  const t = useTranslations("rollouts");
  const r = useTranslations("releases");
  const common = useTranslations("common");
  const notify = useNotify();
  const notice = useOfferNotice();
  const go = useMutation({
    mutationFn: () => api<OfferResult>("/rollouts/update", { method: "POST", json: { chip: target.chip, board: target.board } }),
    onSuccess: (result) => {
      notice(result);
      onClose();
    },
    onError: notify.failed,
  });
  const parts = [target.firmware, target.models, target.vision]
    .filter((one): one is ReleaseBrief => one !== null)
    .map((one) => `${r(`kind_${one.kind}`)} ${one.version}`)
    .join(" · ");
  const more = target.behind - target.behindBoards.length;
  return (
    <LayerDialog.Alert open onOpenChange={(open) => (open ? null : onClose())} dismissDisabled={go.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("updateTitle", { target: targetName(target.chip, target.board, (board) => r("boardLabel", { board })) })}</LayerDialog.Title>
        <LayerDialog.Description>{t("updateAsk", { count: target.behind, parts })}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-3">
            <ul className="m-0 flex max-h-64 list-none flex-col overflow-y-auto p-0">
              {target.behindBoards.map((one) => (
                <li key={one.deviceId} className="flex items-baseline justify-between gap-3 border-b border-kumo-hairline py-1.5 last:border-0">
                  <span className="min-w-0 truncate">{one.name ?? <span className="font-mono">{one.deviceId}</span>}</span>
                  <span className="shrink-0 font-mono text-sm text-kumo-subtle">{`${r(`kind_${one.step.kind}`)} ${one.step.version}`}</span>
                </li>
              ))}
            </ul>
            {more > 0 ? <p className="m-0 text-sm text-kumo-subtle">{t("updateMore", { count: more })}</p> : null}
            {target.offline > 0 ? <p className="m-0 text-sm text-pretty text-kumo-subtle">{t("updateOffline", { count: target.offline })}</p> : null}
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary loading={go.isPending} onClick={() => go.mutate()}>
            {t("updateBoards", { count: target.behind })}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Alert>
  );
}

/** One target's standing: how many boards run its newest releases, what holds the rest, and the button that moves them. */
function TargetStanding({ target, staff }: { target: FleetTarget; staff: boolean }) {
  const t = useTranslations("rollouts");
  const r = useTranslations("releases");
  const [asking, setAsking] = useState(false);
  const name = targetName(target.chip, target.board, (board) => r("boardLabel", { board }));
  const hold = [
    target.updating > 0 ? t("fleetUpdating", { count: target.updating }) : null,
    target.offline > 0 ? t("fleetOffline", { count: target.offline }) : null,
    target.blocked > 0 ? t("fleetBlocked", { count: target.blocked }) : null,
  ].filter(Boolean);
  return (
    <div className="flex flex-col gap-2.5">
      <Meter
        label={name}
        value={target.boards === 0 ? 0 : (target.current / target.boards) * kPercent}
        customValue={t("fleetCurrent", { current: target.current, boards: target.boards })}
        indicatorClassName={target.current === target.boards ? "from-kumo-success via-kumo-success to-kumo-success" : undefined}
      />
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-sm">
        {[target.firmware, target.models, target.vision]
          .filter((one): one is ReleaseBrief => one !== null)
          .map((one) => (
            <Link key={one.id} href={`/releases/${one.id}`} className="text-kumo-subtle hover:text-kumo-link hover:underline">
              {r(`kind_${one.kind}`)} <span className="font-mono">{one.version}</span>
            </Link>
          ))}
      </div>
      {hold.length > 0 || target.failed > 0 ? (
        <p className="m-0 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-kumo-subtle">
          {hold.join(" · ")}
          {target.failed > 0 ? (
            <Link href="/rollouts?show=failed" className="text-kumo-danger hover:underline">
              {t("fleetFailed", { count: target.failed })}
            </Link>
          ) : null}
        </p>
      ) : null}
      {staff && target.behind > 0 ? (
        <Button variant="secondary" size="sm" icon={ArrowsClockwiseIcon} className="self-start" onClick={() => setAsking(true)}>
          {t("updateBoards", { count: target.behind })}
        </Button>
      ) : null}
      {asking ? <UpdateTargetDialog target={target} onClose={() => setAsking(false)} /> : null}
    </div>
  );
}

/** The device list's Bản cập nhật card, as face attendance's kiosk list holds it: each target, one button (KEHOACH 10.10). */
export function FleetAside({ staff }: { staff: boolean }) {
  const t = useTranslations("rollouts");
  const fleet = useFleet();
  return (
    <AsideCard title={t("fleetTitle")} action={<Link href="/releases" className="text-sm font-normal text-kumo-link hover:underline">{t("fleetReleases")}</Link>}>
      {!fleet.data ? (
        <SkeletonLine minWidth={40} maxWidth={80} />
      ) : fleet.data.length === 0 ? (
        <p className="m-0 text-pretty text-kumo-subtle">{t("fleetEmpty")}</p>
      ) : (
        <div className="flex flex-col divide-y divide-kumo-hairline">
          {fleet.data.map((target) => (
            <div key={`${target.chip}-${target.board}`} className="py-3 first:pt-0 last:pb-0">
              <TargetStanding target={target} staff={staff} />
            </div>
          ))}
        </div>
      )}
    </AsideCard>
  );
}

/** The head of the release list: each target as a card of its own, so the list opens on what to do (KEHOACH 10.12). */
export function FleetGrid() {
  const t = useTranslations("rollouts");
  const fleet = useFleet();
  if (fleet.data && fleet.data.length === 0) {
    return null;
  }
  return (
    <section aria-label={t("fleetTitle")} className="mb-6 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      {(fleet.data ?? [null]).map((target, at) => (
        <LayerCard key={target ? `${target.chip}-${target.board}` : at} className="h-full">
          <LayerCard.Primary className="flex h-full flex-col gap-3">
            {target ? <TargetStanding target={target} staff /> : <SkeletonLine minWidth={40} maxWidth={80} />}
          </LayerCard.Primary>
        </LayerCard>
      ))}
    </section>
  );
}

/** The overview's card of boards behind their newest release; it stays away while nothing was ever released. */
export function FleetHomeCard() {
  const t = useTranslations("rollouts");
  const r = useTranslations("releases");
  const fleet = useFleet();
  const targets = fleet.data ?? [];
  if (targets.length === 0) {
    return null;
  }
  const waiting = targets.filter((one) => one.current < one.boards);
  return (
    <HomeCard title={t("fleetTitle")} link={{ href: "/releases", label: t("fleetReleases") }}>
      {waiting.length === 0 ? (
        <AllClear>{t("fleetAllCurrent")}</AllClear>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0">
          {waiting.map((one) => (
            <li key={`${one.chip}-${one.board}`} className="border-b border-kumo-hairline last:border-0">
              <Link href="/releases" className="flex min-h-11 items-center gap-3 px-4 hover:bg-kumo-tint">
                <span className="min-w-0 flex-1 truncate">{targetName(one.chip, one.board, (board) => r("boardLabel", { board }))}</span>
                <span className={cn("shrink-0 font-medium tabular-nums", one.failed > 0 ? "text-kumo-danger" : "text-kumo-warning")}>
                  {t("fleetBehindOf", { behind: one.boards - one.current, boards: one.boards })}
                </span>
                <CaretRightIcon size={14} className="shrink-0 text-kumo-subtle" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </HomeCard>
  );
}

/** The sentence about a board's newest offer while it moves or after it ended short of the release. */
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

/** A board's update standing, read once for its facts, its button and its banner. */
export function useBoardUpdate(deviceId: string, enabled: boolean) {
  return useQuery({ queryKey: ROLLOUT_KEYS.board(deviceId), enabled, queryFn: () => api<BoardUpdate>(`/rollouts/${deviceId}`) });
}

/** Beside a running version: Mới nhất, or the newer one waiting for this board. */
export function VersionMark({ update, kind }: { update: BoardUpdate | undefined; kind: ReleaseKind }) {
  const t = useTranslations("rollouts");
  const newest = update?.newest.find((one) => one.release.kind === kind);
  if (!newest) {
    return null;
  }
  return newest.refusal === RUNNING ? (
    <StatePill tone="good">{t("markNewest")}</StatePill>
  ) : (
    <StatePill tone="waiting">{t("markNewer", { version: newest.release.version })}</StatePill>
  );
}

/** The board's one update button: its next step, firmware first; a board that cannot take it says why. */
export function UpdateBoardButton({ deviceId, update }: { deviceId: string; update: BoardUpdate | undefined }) {
  const t = useTranslations("rollouts");
  const r = useTranslations("releases");
  const refusalWord = useRefusalWord();
  const notify = useNotify();
  const notice = useOfferNotice();
  const go = useMutation({
    mutationFn: () => api<OfferResult>(`/rollouts/${deviceId}/update`, { method: "POST" }),
    onSuccess: notice,
    onError: notify.failed,
  });
  const step = update?.enabled ? update.newest.find((one) => one.refusal !== RUNNING) : undefined;
  if (!step) {
    return null;
  }
  return (
    <div className="flex flex-col gap-1">
      <Button
        variant="ghost"
        size="sm"
        icon={ArrowsClockwiseIcon}
        className="justify-start"
        loading={go.isPending}
        disabled={step.refusal !== null}
        onClick={() => go.mutate()}
      >
        {t("updateTo", { kind: r(`kind_${step.release.kind}`), version: step.release.version })}
      </Button>
      {step.refusal ? <span className="ps-2 text-sm text-kumo-subtle">{refusalWord(step.refusal)}</span> : null}
    </div>
  );
}

/** The banner of a board's newest offer, only while it moves or after it ended short; a finished one says nothing. */
export function OfferBanner({ update }: { update: BoardUpdate | undefined }) {
  const sentence = useOfferSentence();
  const offer = update?.offer;
  if (!offer || offer.state === "DONE") {
    return null;
  }
  const broke = offer.state === "FAILED" || offer.state === "ROLLED_BACK";
  const going = offer.state === "WAITING" || offer.state === "UPDATING";
  const icon = broke ? <WarningCircleIcon weight="fill" /> : going ? <Loader size="sm" /> : <WarningIcon weight="fill" />;
  return <Banner variant={broke ? "error" : going ? "default" : "alert"} icon={icon} description={sentence(offer)} className="text-pretty" />;
}

/** A release's page head action and its count of the boards of its target (KEHOACH 10.12). */
export function useReleaseBoards(releaseId: string) {
  return useQuery({
    queryKey: ROLLOUT_KEYS.ofRelease(releaseId, "counts"),
    queryFn: () => api<Record<"all" | "offerable" | (typeof ROLLOUT_SHOWS)[number], number>>(`/releases/${releaseId}/boards/counts`),
  });
}

/** Offer one release to every board of its target that can take it, after a question naming the count. */
export function OfferAllButton({ releaseId, version, count }: { releaseId: string; version: string; count: number }) {
  const t = useTranslations("rollouts");
  const common = useTranslations("common");
  const notify = useNotify();
  const notice = useOfferNotice();
  const [asking, setAsking] = useState(false);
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
      <Button variant="primary" icon={ArrowsClockwiseIcon} disabled={count === 0} onClick={() => setAsking(true)}>
        {t("updateBoards", { count })}
      </Button>
      {asking ? (
        <LayerDialog.Alert open onOpenChange={(open) => (open ? null : setAsking(false))} dismissDisabled={go.isPending}>
          <LayerDialog.Content closeLabel={common("close")}>
            <LayerDialog.Title>{t("offerAllTitle", { version })}</LayerDialog.Title>
            <LayerDialog.Description>{t("offerAllAsk", { count, version })}</LayerDialog.Description>
            <LayerDialog.Actions dismissLabel={common("cancel")}>
              <LayerDialog.Actions.Primary loading={go.isPending} onClick={() => go.mutate()}>
                {t("updateBoards", { count })}
              </LayerDialog.Actions.Primary>
            </LayerDialog.Actions>
          </LayerDialog.Content>
        </LayerDialog.Alert>
      ) : null}
    </>
  );
}

/** How the boards of a release's target stand against it, each count leading to the Tiến độ cập nhật tab. */
export function ReleaseBoardsCard({ releaseId, version }: { releaseId: string; version: string }) {
  const t = useTranslations("rollouts");
  const counts = useReleaseBoards(releaseId);
  const held = counts.data;
  const search = `q=${encodeURIComponent(version)}`;
  const rows = held
    ? [
        { key: "done", label: t("countRunning"), value: held.done, href: `/rollouts?${search}&show=done`, tone: held.done > 0 ? "text-kumo-success" : undefined },
        { key: "behind", label: t("countBehind"), value: held.all - held.done, href: `/rollouts?${search}`, tone: undefined },
        { key: "active", label: t("countUpdating"), value: held.active, href: `/rollouts?${search}&show=active`, tone: held.active > 0 ? "text-kumo-warning" : undefined },
        { key: "failed", label: t("countFailed"), value: held.failed, href: `/rollouts?${search}&show=failed`, tone: held.failed > 0 ? "text-kumo-danger" : undefined },
      ]
    : [];
  return (
    <LayerCard>
      <LayerCard.Secondary className="justify-between">
        <span>{t("boardsTitle")}</span>
        {held ? <span className="text-sm font-normal text-kumo-subtle tabular-nums">{t("boardsOfTarget", { count: held.all })}</span> : null}
      </LayerCard.Secondary>
      <LayerCard.Primary className="@container p-0">
        {!held ? (
          <div className="flex flex-col gap-3 p-4">
            <SkeletonLine minWidth={40} maxWidth={80} />
            <SkeletonLine minWidth={30} maxWidth={70} />
          </div>
        ) : held.all === 0 ? (
          <div className="p-4">
            <p className="m-0 flex items-center gap-2 text-kumo-subtle">
              <CheckCircleIcon size={16} aria-hidden />
              {t("boardsNone")}
            </p>
          </div>
        ) : (
          <ul className="m-0 grid list-none grid-cols-2 p-0 @md:grid-cols-4">
            {rows.map((row) => (
              <li key={row.key} className="border-kumo-hairline not-last:border-e">
                <Link href={row.href} className="flex flex-col gap-0.5 px-4 py-3 hover:bg-kumo-tint">
                  <span className={cn("text-2xl font-semibold tabular-nums", row.tone)}>{row.value}</span>
                  <span className="text-sm text-kumo-subtle">{row.label}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </LayerCard.Primary>
    </LayerCard>
  );
}
