"use client";

import { Banner, Button, LayerDialog, Loader, Meter } from "@cloudflare/kumo";
import { ArrowsClockwiseIcon, CheckCircleIcon, NotepadIcon, WarningCircleIcon, WarningIcon } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";

import { BoardCard } from "@/components/devices/device-cards";
import { CHIP_NAME, useSeen } from "@/components/devices/shared";
import type { ReleaseKind, RolloutState } from "@/components/releases/shared";
import { useNotify } from "@/components/ui/notify";
import { AsideCard, DeskOnlyLine, useDeskOnly, usePhone } from "@/components/ui/page";
import { SkeletonLine } from "@/components/ui/skeleton";
import { Link } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { useCodeWords } from "@/lib/fault";
import { DEVICE_KEYS, ROLLOUT_KEYS, type DeviceDetail } from "@/lib/socket";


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
  /** How much of the image the recovery app has written in its current try, 0..100; UPDATING and STUCK only. */
  progressPct: number | null;
  /** The board took the offer and has been offline since, as a recovery app without Wi-Fi leaves it. */
  offline: boolean;
  /** When the board first reported from the recovery app in this update. */
  recoverySince: string | null;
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

function useFleet(projectId?: string) {
  return useQuery({
    queryKey: [...ROLLOUT_KEYS.fleet, projectId ?? ""],
    queryFn: () => api<FleetTarget[]>(projectId ? `/rollouts/fleet?projectId=${projectId}` : "/rollouts/fleet"),
  });
}

/** The device list's Bản mới nhất card, as face attendance's kiosk list holds it: the newest of each chip and board, how
 *  many boards run something older, and one button for the whole fleet; with the list filtered to a project, for that
 *  project's boards alone (KEHOACH 10.10). */
export function LatestReleasesCard({ project }: { project?: { id: string; name: string } }) {
  const t = useTranslations("rollouts");
  const r = useTranslations("releases");
  const common = useTranslations("common");
  const targetName = useTargetName();
  const partName = usePartName();
  const notice = useOfferNotice();
  const notify = useNotify();
  const fleet = useFleet(project?.id);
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
    mutationFn: () => api<OfferResult>("/rollouts/update", { method: "POST", json: project ? { projectId: project.id } : {} }),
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
  const pressLabel = project ? t("updateProject", { count: behind }) : t("updateAll", { count: behind });

  return (
    <AsideCard
      title={t("latestTitle")}
      action={
        <Link href="/releases" className="text-sm font-normal text-kumo-link hover:underline">
          {t("latestAll")}
        </Link>
      }
    >
      {project ? <p className="m-0 mb-2 text-sm text-pretty text-kumo-subtle">{t("latestOfProject", { name: project.name })}</p> : null}
      {!fleet.data ? (
        <SkeletonLine minWidth={40} maxWidth={80} />
      ) : targets.length === 0 ? (
        <p className="m-0 text-pretty text-kumo-subtle">{project ? t("latestProjectEmpty") : t("latestEmpty")}</p>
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
          <LayerDialog.Title>{project ? t("updateProjectTitle", { name: project.name }) : t("updateAllTitle")}</LayerDialog.Title>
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

const kSecondMs = 1_000;
const kMinuteMs = 60_000;
// Below this a wait reads in seconds, as face attendance's otaBusy counts them; above it in minutes.
const kSecondsShownMs = 120_000;

function sinceMs(iso: string | null, now: number): number {
  return iso ? Math.max(0, now - Date.parse(iso)) : 0;
}

/** The sentences about a board's newest offer, from waiting on it to how it ended, as face attendance's update card says
 *  them, with how long the board has been at it (KEHOACH 7.6, 10.10). */
function useOfferSentence(): (offer: Offer, now: number, lastSeenAt: string | null) => string {
  const t = useTranslations("rollouts");
  const r = useTranslations("releases");
  const format = useFormatter();
  const reasonOf = useOtaReason();
  const seen = useSeen();
  const elapsed = (ms: number) =>
    ms < kSecondsShownMs ? t("elapsedSeconds", { seconds: Math.round(ms / kSecondMs) }) : t("elapsedMinutes", { minutes: Math.floor(ms / kMinuteMs) });
  return (offer, now, lastSeenAt) => {
    const what = { kind: r(`kind_${offer.release.kind}`), version: offer.release.version };
    const at = format.dateTime(new Date(offer.offeredAt), { dateStyle: "short", timeStyle: "short" });
    const pct = offer.progressPct;
    const reason = offer.reason ? reasonOf(offer.reason) : null;
    if (offer.offline && (offer.state === "WAITING" || offer.state === "UPDATING" || offer.state === "STUCK")) {
      return t("sayLost", { ...what, ago: seen(lastSeenAt) });
    }
    switch (offer.state) {
      case "WAITING":
        return offer.busy ? `${t("sayWaitingBusy", { ...what, at })} ${elapsed(sinceMs(offer.offeredAt, now))}` : t("sayWaitingStalled", { ...what, at });
      case "UPDATING": {
        const doing =
          reason === null
            ? pct === null
              ? t("sayUpdating", what)
              : t("sayUpdatingPct", { ...what, pct })
            : pct === null
              ? t("sayUpdatingAgain", { ...what, reason })
              : t("sayUpdatingAgainPct", { ...what, reason, pct });
        return offer.recoverySince ? `${doing} ${elapsed(sinceMs(offer.recoverySince, now))}` : doing;
      }
      case "STUCK": {
        const minutes = Math.floor(sinceMs(offer.recoverySince ?? offer.offeredAt, now) / kMinuteMs);
        return reason === null ? t("saySTUCKNoTry", { ...what, minutes }) : t("saySTUCK", { ...what, minutes, reason });
      }
      case "FAILED":
        return t("sayFailed", { ...what, reason: reason ?? "" });
      case "DONE":
        return t("sayDONE", what);
      case "EXPIRED":
        return t("sayEXPIRED", what);
      case "ROLLED_BACK":
        return t("sayROLLED_BACK", what);
      case "INTERRUPTED":
        return t("sayINTERRUPTED", what);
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
  // A board that took the offer and dropped off is neither moving nor done: it waits for Wi-Fi in the recovery app.
  const lost = offer !== null && offer.offline && (offer.state === "WAITING" || offer.state === "UPDATING" || offer.state === "STUCK");
  const going = offer !== null && !lost && (offer.state === "UPDATING" || (offer.state === "WAITING" && offer.busy));
  const now = useNow({ updateInterval: going ? kSecondMs : kMinuteMs }).getTime();
  const blocked = waiting[0]?.refusal && waiting[0].refusal !== "OTA_IN_PROGRESS" && waiting[0].refusal !== "DEVICE_OFFLINE" ? waiting[0].refusal : null;
  const again = offer !== null && offer.state !== "DONE" && waiting.some((one) => one.release.id === offer.release.id);
  const label = going
    ? t("boardUpdating")
    : !device.online
      ? t("boardOffline")
      : again
        ? t("boardRetry")
        : t("boardUpdate");

  const stuck = offer?.state === "STUCK";
  const broke = offer?.state === "FAILED" || offer?.state === "ROLLED_BACK" || stuck;
  // Only when there is something to do: a board on the newest release shows its versions in Thông tin (KEHOACH 10.12).
  if (!held || (waiting.length === 0 && !going && !broke && !lost)) {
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

  const told = offer
    ? [
        sentence(offer, now, device.lastSeenAt),
        stuck && !lost ? t("stuckNext") : null,
        held?.next && going ? t("boardNext", { kind: partName(held.next) }) : null,
      ]
        .filter(Boolean)
        .join(" ")
    : null;
  const percent = offer && going && offer.state === "UPDATING" ? offer.progressPct : null;
  const summary = lost
    ? t("boardLost")
    : going
      ? percent === null
        ? t("boardUpdating")
        : t("boardUpdatingPct", { pct: percent })
      : stuck
        ? t("boardStuck")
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
            variant={broke && !lost ? "error" : going || offer.state === "DONE" ? "default" : "alert"}
            icon={
              broke && !lost ? (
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
        {percent === null ? null : <Meter label={t("progressLabel")} value={percent} showValue />}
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
