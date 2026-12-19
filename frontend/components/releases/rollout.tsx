"use client";

import { Banner, Button, Checkbox, InputGroup, LayerDialog, Loader, Meter, Radio } from "@cloudflare/kumo";
import { ArrowsClockwiseIcon, CheckCircleIcon, MagnifyingGlassIcon, NotepadIcon, WarningCircleIcon, WarningIcon } from "@phosphor-icons/react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { useEffect, useState, type ReactNode } from "react";

import { useClassName } from "@/components/captures/shared";
import { BoardCard } from "@/components/devices/device-cards";
import { CHIP_NAME, useSeen } from "@/components/devices/shared";
import { ReleaseTarget, useRolloutStateName, type ReleaseKind, type RolloutState } from "@/components/releases/shared";
import { FixObjectsDialog } from "@/components/releases/vision-switch";
import { Failed } from "@/components/ui/failed";
import { useSettled } from "@/components/ui/filter-bar";
import { useNotify } from "@/components/ui/notify";
import { AsideCard, DeskOnlyLine, useDeskOnly, usePhone } from "@/components/ui/page";
import { StatePill } from "@/components/ui/pill";
import { SkeletonLine } from "@/components/ui/skeleton";
import { Link } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { useCodeWords } from "@/lib/fault";
import { DEVICE_KEYS, ROLLOUT_KEYS, type DeviceDetail, type Page } from "@/lib/socket";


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

/** One board of a release's chip and board as the release's Board card lists it (KEHOACH 10.10). */
interface ReleaseBoardRow {
  deviceId: string;
  name: string | null;
  online: boolean;
  fwVersion: string | null;
  modelsVersion: string | null;
  visionVersion: string | null;
  /** The board's newest offer when it is an offer of this release. */
  offer: Offer | null;
  refusal: string | null;
}

/** How many boards of a release's chip and board may take it now, are taking it, run it, or failed to. */
type ReleaseBoardCounts = Record<"all" | "offerable" | "active" | "done" | "failed", number>;

/** One release of a board's chip and board as its Đổi dialog lists it, with why it may not go to the board now. */
interface BoardRelease extends NotedRelease {
  createdAt: string;
  minFwVersion: string | null;
  /** The vision image's class names in channel order; null for other kinds. */
  classes: string[] | null;
  refusal: string | null;
}

const RUNNING = "RELEASE_ALREADY_RUNNING";
const LACKS = "RELEASE_LACKS_OBJECTS";
// Reasons about the board rather than the release: said once above the list, not on every row.
const BOARD_WIDE = new Set(["DEVICE_NOT_ACTIVE", "DEVICE_OFFLINE", "OTA_IN_PROGRESS"]);
const kReleasesPage = 20;
const kClassesShown = 3;
const kBoardsPage = 50;
const GROUP_OF: Record<RolloutState, "active" | "done" | "failed"> = {
  DONE: "done",
  WAITING: "active",
  UPDATING: "active",
  STUCK: "failed",
  EXPIRED: "failed",
  ROLLED_BACK: "failed",
  FAILED: "failed",
  INTERRUPTED: "failed",
};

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

/** The Đổi button of one version row of a board's Thông tin, opening the list of every release of that kind for the
 *  board's chip and board, older ones too, to offer one to this board alone (KEHOACH 10.10). */
export function ChangeRelease({ device, kind }: { device: DeviceDetail; kind: ReleaseKind }) {
  const t = useTranslations("rollouts");
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="ghost" size="xs" onClick={() => setOpen(true)}>
        {t("changeButton")}
      </Button>
      {open ? <ChangeReleaseDialog device={device} kind={kind} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function ChangeReleaseDialog({ device, kind, onClose }: { device: DeviceDetail; kind: ReleaseKind; onClose: () => void }) {
  const t = useTranslations("rollouts");
  const common = useTranslations("common");
  const format = useFormatter();
  const className = useClassName();
  const refusalWord = useRefusalWord();
  const notice = useOfferNotice();
  const notify = useNotify();
  const [search, setSearch] = useState("");
  const settled = useSettled(search.trim());
  const [picked, setPicked] = useState<string | null>(null);
  const [fixing, setFixing] = useState<{ id: string; version: string } | null>(null);
  const board = useQuery({
    queryKey: ROLLOUT_KEYS.board(device.deviceId),
    queryFn: () => api<BoardUpdate>(`/rollouts/${device.deviceId}`),
  });
  const releases = useInfiniteQuery({
    queryKey: ROLLOUT_KEYS.releasesOf(device.deviceId, kind, settled),
    initialPageParam: 0,
    queryFn: ({ pageParam }) => {
      const query = new URLSearchParams({ kind, skip: String(pageParam), take: String(kReleasesPage), ...(settled ? { search: settled } : {}) });
      return api<Page<BoardRelease>>(`/rollouts/${device.deviceId}/releases?${query}`);
    },
    getNextPageParam: (last, pages) => {
      const shown = pages.reduce((sum, one) => sum + one.rows.length, 0);
      return shown < last.total ? shown : undefined;
    },
  });
  const go = useMutation({
    mutationFn: (releaseId: string) => api<OfferResult>(`/releases/${releaseId}/offer`, { method: "POST", json: { deviceIds: [device.deviceId] } }),
    onSuccess: (result) => {
      notice(result);
      if (result.offered.length > 0) {
        onClose();
      }
    },
    onError: notify.failed,
  });
  const rows = releases.data?.pages.flatMap((page) => page.rows) ?? [];
  const total = releases.data?.pages[0]?.total ?? 0;
  // A model that knows none of a picture's objects goes by Sửa việc rồi đổi, which adds objects it knows first (KEHOACH 10.10).
  const chosen = rows.find((one) => one.id === picked && (one.refusal === null || one.refusal === LACKS)) ?? null;
  const boardWide = rows.map((one) => one.refusal).find((code) => code !== null && BOARD_WIDE.has(code));
  const said = (one: BoardRelease) =>
    [
      one.note ?? t("changeNoNote"),
      one.classes
        ? t("changeClasses", {
            count: one.classes.length,
            names: one.classes.slice(0, kClassesShown).map(className).join(", ") + (one.classes.length > kClassesShown ? "…" : ""),
          })
        : null,
      one.minFwVersion ? t("changeMinFw", { version: one.minFwVersion }) : null,
    ]
      .filter(Boolean)
      .join(" · ");

  let list: ReactNode;
  if (releases.isPending) {
    list = (
      <div className="flex flex-col gap-3">
        {Array.from({ length: 3 }, (_, at) => (
          <SkeletonLine key={at} minWidth={40} maxWidth={80} />
        ))}
      </div>
    );
  } else if (releases.isError) {
    list = <Failed onRetry={() => void releases.refetch()} error={releases.error} />;
  } else if (rows.length === 0) {
    list = <p className="m-0 text-pretty text-kumo-subtle">{settled ? t("changeNoMatch") : t("changeEmpty")}</p>;
  } else {
    list = (
      <div className="flex flex-col gap-2">
        <Radio.Group appearance="card" controlPosition="start" value={picked ?? ""} onValueChange={(value) => setPicked(String(value))}>
          <Radio.Legend className="sr-only">{t(`changeTitle_${kind}`)}</Radio.Legend>
          {rows.map((one) => (
            <Radio.Item
              key={one.id}
              value={one.id}
              disabled={one.refusal !== null && one.refusal !== LACKS}
              label={
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="font-mono">{one.version}</span>
                  <span className="text-sm font-normal text-kumo-subtle">{format.dateTime(new Date(one.createdAt), { dateStyle: "short", timeStyle: "short" })}</span>
                  {one.refusal === RUNNING ? <StatePill tone="good">{t("changeRunning")}</StatePill> : null}
                </span>
              }
              description={
                <span className="flex flex-col gap-0.5 text-pretty">
                  <span>{said(one)}</span>
                  {one.refusal && one.refusal !== RUNNING && !BOARD_WIDE.has(one.refusal) ? <span className="text-kumo-danger">{refusalWord(one.refusal)}</span> : null}
                </span>
              }
            />
          ))}
        </Radio.Group>
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-kumo-subtle">
          <span className="tabular-nums">{common("showingOf", { shown: rows.length, total })}</span>
          {releases.hasNextPage ? (
            <Button variant="ghost" size="sm" loading={releases.isFetchingNextPage} onClick={() => void releases.fetchNextPage()}>
              {common("loadMore")}
            </Button>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <LayerDialog.Root open onOpenChange={(open) => (open ? null : onClose())}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t(`changeTitle_${kind}`)}</LayerDialog.Title>
        <LayerDialog.Description>{t("changeLead", { board: device.name ?? device.deviceId })}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-3">
            {board.data && !board.data.enabled ? <p className="m-0 text-sm text-pretty text-kumo-subtle">{t("boardOff")}</p> : null}
            {boardWide ? <p className="m-0 text-sm text-pretty text-kumo-subtle">{t(`changeBoard_${boardWide}` as never)}</p> : null}
            {search !== "" || total > kReleasesPage ? (
              <InputGroup>
                <InputGroup.Addon>
                  <MagnifyingGlassIcon />
                </InputGroup.Addon>
                <InputGroup.Input
                  type="search"
                  value={search}
                  placeholder={t("changeSearch")}
                  aria-label={t("changeSearch")}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </InputGroup>
            ) : null}
            <div className="max-h-[min(28rem,55dvh)] overflow-y-auto">{list}</div>
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary
            loading={go.isPending}
            disabled={!chosen}
            onClick={() => (chosen?.refusal === LACKS ? setFixing({ id: chosen.id, version: chosen.version }) : chosen && go.mutate(chosen.id))}
          >
            {chosen?.refusal === LACKS ? t("fixButton") : t("changeGo")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
      {fixing ? <FixObjectsDialog device={device} release={fixing} onDone={onClose} onClose={() => setFixing(null)} /> : null}
    </LayerDialog.Root>
  );
}

/** A release's board counts, for its Board card's count line and its tick-all button. */
function useReleaseBoards(releaseId: string) {
  return useQuery({
    queryKey: ROLLOUT_KEYS.ofRelease(releaseId),
    queryFn: () => api<ReleaseBoardCounts>(`/releases/${releaseId}/boards/counts`),
  });
}

/** How a board stands against a release: running it, its offer of it moving or failed, or why it may not take it now; the
 *  reason reads red as in a board's Đổi dialog, one about the board itself in grey, nothing when it may go. */
function Standing({ row }: { row: ReleaseBoardRow }) {
  const t = useTranslations("rollouts");
  const stateName = useRolloutStateName();
  const refusalWord = useRefusalWord();
  if (row.refusal === RUNNING) {
    return <StatePill tone="good">{t("boardsRunning")}</StatePill>;
  }
  const moving = row.offer && GROUP_OF[row.offer.state] === "active";
  const failed = row.offer && GROUP_OF[row.offer.state] === "failed";
  return (
    <>
      {moving || failed ? <StatePill tone={moving ? "waiting" : "bad"}>{stateName(row.offer?.state ?? "")}</StatePill> : null}
      {row.refusal && !moving ? (
        <span className={BOARD_WIDE.has(row.refusal) ? "text-sm text-kumo-subtle" : "text-sm text-pretty text-kumo-danger"}>{refusalWord(row.refusal)}</span>
      ) : null}
    </>
  );
}

/** A release's Board card, a ticked list as a new dataset's: the boards of its chip and board, each with the version of that
 *  kind it runs and why it may not take the release now, offered the release when ticked; the button names the boards that go,
 *  beside them (KEHOACH 10.10). */
export function ReleaseBoards({ release }: { release: { id: string; kind: ReleaseKind; version: string; chip: string; board: string } }) {
  const t = useTranslations("rollouts");
  const common = useTranslations("common");
  const notice = useOfferNotice();
  const notify = useNotify();
  const [typed, setTyped] = useState("");
  const search = useSettled(typed.trim());
  // Every board that may take it, loaded or not, or the ticked ones.
  const [picked, setPicked] = useState<ReadonlySet<string> | "all">(new Set());
  const [asking, setAsking] = useState(false);
  const deskOnly = useDeskOnly(t("offerAllTitle", { version: release.version }), t("fleetDeskOnly"));
  const counts = useReleaseBoards(release.id);
  const boards = useInfiniteQuery({
    queryKey: [...ROLLOUT_KEYS.ofRelease(release.id), "rows", search],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => {
      const query = new URLSearchParams({ skip: String(pageParam), take: String(kBoardsPage), ...(search ? { search } : {}) });
      return api<Page<ReleaseBoardRow>>(`/releases/${release.id}/boards?${query}`);
    },
    getNextPageParam: (last, pages) => {
      const shown = pages.reduce((sum, one) => sum + one.rows.length, 0);
      return shown < last.total ? shown : undefined;
    },
  });
  useEffect(() => setPicked(new Set()), [search]);
  const rows = boards.data?.pages.flatMap((page) => page.rows) ?? [];
  const total = boards.data?.pages[0]?.total ?? 0;
  const tally = counts.data;
  const offerable = tally?.offerable ?? 0;
  const ticked = (row: ReleaseBoardRow) => row.refusal === null && (picked === "all" || picked.has(row.deviceId));
  const chosen = rows.filter(ticked);
  const count = picked === "all" ? offerable : chosen.length;
  const toggle = (row: ReleaseBoardRow) => {
    const next = new Set(picked === "all" ? rows.filter((one) => one.refusal === null).map((one) => one.deviceId) : picked);
    if (!next.delete(row.deviceId)) {
      next.add(row.deviceId);
    }
    setPicked(next);
  };
  const go = useMutation({
    mutationFn: () =>
      picked === "all"
        ? api<OfferResult>(`/releases/${release.id}/offer-all`, { method: "POST" })
        : api<OfferResult>(`/releases/${release.id}/offer`, { method: "POST", json: { deviceIds: chosen.map((one) => one.deviceId) } }),
    onSuccess: (result) => {
      notice(result);
      setPicked(new Set());
      setAsking(false);
    },
    onError: notify.failed,
  });
  const running = (row: ReleaseBoardRow) => ({ FIRMWARE: row.fwVersion, MODELS: row.modelsVersion, VISION: row.visionVersion })[release.kind];
  const nameOf = (row: ReleaseBoardRow) => row.name ?? row.deviceId;
  const label = picked === "all" ? t("offerAllButton", { count }) : t("boardsChosen", { count });
  const named = picked === "all" ? rows.filter((one) => one.refusal === null) : chosen;

  let list: ReactNode;
  if (boards.isPending) {
    list = <SkeletonLine minWidth={40} maxWidth={80} />;
  } else if (boards.isError) {
    list = <Failed onRetry={() => void boards.refetch()} error={boards.error} />;
  } else if (rows.length === 0) {
    list = <p className="m-0 px-2 py-1.5 text-pretty text-kumo-subtle">{search ? t("boardsNoMatch") : t("boardsEmpty")}</p>;
  } else {
    list = (
      <ul className="m-0 flex list-none flex-col p-0">
        {rows.map((row) => (
          <li key={row.deviceId}>
            <label
              className={`flex items-start gap-2.5 rounded-md px-2 py-2 ${row.refusal === null ? "cursor-pointer hover:bg-kumo-tint" : "cursor-default"}`}
            >
              <Checkbox checked={ticked(row)} disabled={row.refusal !== null} onCheckedChange={() => toggle(row)} aria-label={nameOf(row)} className="mt-0.5" />
              <span className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                  <span className={row.name ? "font-medium" : "font-mono text-sm"}>{nameOf(row)}</span>
                  {row.name ? <span className="font-mono text-xs text-kumo-subtle">{row.deviceId}</span> : null}
                  <span className="text-sm text-kumo-subtle">{t("boardsRuns", { version: running(row) ?? common("empty") })}</span>
                </span>
                <span className="flex flex-wrap items-center gap-2">
                  <Standing row={row} />
                </span>
              </span>
            </label>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <section className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h2 className="m-0 flex flex-wrap items-baseline gap-x-2 text-base font-semibold">
          {t("boardsTitle")}
          <span className="text-sm font-normal text-kumo-subtle">
            <ReleaseTarget chip={release.chip} board={release.board} />
          </span>
        </h2>
        {tally ? <span className="text-sm text-kumo-subtle tabular-nums">{t("boardsTally", { offerable: tally.offerable, all: tally.all })}</span> : null}
      </div>
      {total > kBoardsPage || typed !== "" ? (
        <InputGroup>
          <InputGroup.Addon>
            <MagnifyingGlassIcon />
          </InputGroup.Addon>
          <InputGroup.Input type="search" value={typed} placeholder={t("boardsSearch")} aria-label={t("boardsSearch")} onChange={(event) => setTyped(event.target.value)} />
        </InputGroup>
      ) : null}
      <div className="max-h-96 overflow-y-auto rounded-lg border border-kumo-hairline p-1.5">
        {list}
        {boards.hasNextPage ? (
          <div className="flex flex-wrap items-center justify-between gap-2 px-2 pt-1 text-sm text-kumo-subtle">
            <span className="tabular-nums">{common("showingOf", { shown: rows.length, total })}</span>
            <Button variant="ghost" size="sm" loading={boards.isFetchingNextPage} onClick={() => void boards.fetchNextPage()}>
              {common("loadMore")}
            </Button>
          </div>
        ) : null}
      </div>
      {offerable > 0 ? (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {picked === "all" || count > 0 ? (
            <Button variant="ghost" size="sm" onClick={() => setPicked(new Set())}>
              {t("boardsUntick")}
            </Button>
          ) : (
            <Button variant="ghost" size="sm" onClick={() => setPicked("all")}>
              {t("boardsTickAll", { count: offerable })}
            </Button>
          )}
          <Button variant="primary" icon={ArrowsClockwiseIcon} disabled={count === 0} onClick={() => (count > 1 ? deskOnly.run(() => setAsking(true)) : setAsking(true))}>
            {label}
          </Button>
        </div>
      ) : null}
      {deskOnly.sheet}
      <LayerDialog.Alert open={asking} onOpenChange={(open) => (open ? null : setAsking(false))} dismissDisabled={go.isPending}>
        <LayerDialog.Content closeLabel={common("close")}>
          <LayerDialog.Title>{t("offerAllTitle", { version: release.version })}</LayerDialog.Title>
          <LayerDialog.Description>{t("boardsChosenAsk", { count, version: release.version })}</LayerDialog.Description>
          <LayerDialog.Body>
            <div className="flex flex-col gap-3">
              <ul className="m-0 flex max-h-64 list-none flex-col overflow-y-auto p-0">
                {named.map((one) => (
                  <li key={one.deviceId} className="flex items-baseline justify-between gap-3 border-b border-kumo-hairline py-1.5 last:border-0">
                    <span className={one.name ? "min-w-0 truncate" : "min-w-0 truncate font-mono"}>{nameOf(one)}</span>
                    <span className="shrink-0 font-mono text-sm text-kumo-subtle">{running(one) ?? common("empty")}</span>
                  </li>
                ))}
              </ul>
              {count > named.length ? <p className="m-0 text-sm text-kumo-subtle">{t("updateMore", { count: count - named.length })}</p> : null}
              <p className="m-0 text-sm text-pretty text-kumo-subtle">{t("offerAllNote")}</p>
            </div>
          </LayerDialog.Body>
          <LayerDialog.Actions dismissLabel={common("cancel")}>
            <LayerDialog.Actions.Primary loading={go.isPending} onClick={() => go.mutate()}>
              {label}
            </LayerDialog.Actions.Primary>
          </LayerDialog.Actions>
        </LayerDialog.Content>
      </LayerDialog.Alert>
    </section>
  );
}
