"use client";

import { Banner, Button, LayerCard, Loader } from "@cloudflare/kumo";
import { ArrowsClockwiseIcon, CheckCircleIcon, InfoIcon, WarningCircleIcon, WarningIcon } from "@phosphor-icons/react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useState, type ReactNode } from "react";

import type { ReleaseKind } from "@/components/releases/shared";
import { DataTable, type Column } from "@/components/tables/data-table";
import { FilterBar, useSettled } from "@/components/ui/filter-bar";
import { useNotify } from "@/components/ui/notify";
import { StatePill, type Tone } from "@/components/ui/pill";
import { SkeletonLine } from "@/components/ui/skeleton";
import { Link } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { useCodeWords } from "@/lib/fault";
import { ROLLOUT_KEYS, type Page } from "@/lib/socket";

export const ROLLOUT_STATES = ["DONE", "WAITING", "EXPIRED", "UPDATING", "ROLLED_BACK", "FAILED", "INTERRUPTED"] as const;
export type RolloutState = (typeof ROLLOUT_STATES)[number];
export const ROLLOUT_SHOWS = ["active", "done", "failed"] as const;

/** A board's newest offer as the api states it from the board's reports (KEHOACH 10.10). */
export interface Offer {
  release: { id: string; kind: ReleaseKind; version: string };
  state: RolloutState;
  /** lastOtaResult of a failed attempt, or of the previous try while the board is in the recovery app. */
  reason: string | null;
  busy: boolean;
  offeredAt: string;
  offeredBy: { id: string; name: string } | null;
  linkExpiresAt: string;
}

export interface ReleaseBoardRow {
  deviceId: string;
  name: string | null;
  online: boolean;
  fwVersion: string | null;
  modelsVersion: string | null;
  offer: Offer | null;
  /** Why the release may not go to the board now; null when it may. */
  refusal: string | null;
}

export interface RolloutRow extends Omit<ReleaseBoardRow, "offer" | "refusal"> {
  chip: string | null;
  board: string | null;
  offer: Offer;
}

interface BoardUpdate {
  enabled: boolean;
  offer: Offer | null;
  newest: { release: Offer["release"]; createdAt: string; note: string | null; refusal: string | null }[];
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
const kPage = 50;
// Rows offered in one press, as the api's BATCH_MAX, read in pages as large as the api serves.
const kBatch = 500;
const kPageMax = 200;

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

/** Why a board may not be offered a release now, in a few words for a table cell. */
export function useRefusalWord(): (code: string) => string {
  const t = useTranslations("rollouts");
  return (code) => (t.has(`refusal_${code}` as never) ? t(`refusal_${code}` as never) : code);
}

/** The sentence a board's card says about its newest offer. */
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

function OfferBanner({ offer }: { offer: Offer }) {
  const sentence = useOfferSentence();
  const broke = offer.state === "FAILED" || offer.state === "ROLLED_BACK";
  const going = offer.state === "WAITING" || offer.state === "UPDATING";
  const icon = broke ? (
    <WarningCircleIcon weight="fill" />
  ) : going ? (
    <Loader size="sm" />
  ) : offer.state === "DONE" ? (
    <CheckCircleIcon weight="fill" />
  ) : (
    <WarningIcon weight="fill" />
  );
  return <Banner variant={broke ? "error" : going || offer.state === "DONE" ? "default" : "alert"} icon={icon} description={sentence(offer)} className="text-pretty" />;
}

/** Offer a release to boards, and say how it went: how many took it, and the first refused board's reason. */
function useOffer(onDone?: () => void) {
  const t = useTranslations("rollouts");
  const notify = useNotify();
  const words = useCodeWords();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: ({ releaseId, deviceIds }: { releaseId: string; deviceIds: string[] }) =>
      api<OfferResult>(`/releases/${releaseId}/offer`, { method: "POST", json: { deviceIds } }),
    onSuccess: (result) => {
      void cache.invalidateQueries({ queryKey: ROLLOUT_KEYS.all });
      onDone?.();
      if (result.offered.length === 0) {
        notify.failed(words(result.refused[0]?.code ?? ""));
        return;
      }
      const refused = result.refused.length > 0 ? t("offerSomeRefused", { count: result.refused.length, reason: words(result.refused[0].code) }) : undefined;
      notify.done(t("offerSent", { count: result.offered.length }), refused);
    },
    onError: notify.failed,
  });
}

/** A board's Cập nhật card: its newest offer, and the newest firmware and models for its chip and board, each with an
 *  Update button or why it waits (KEHOACH 10.10, 10.12). */
export function UpdateCard({ deviceId }: { deviceId: string }) {
  const t = useTranslations("rollouts");
  const r = useTranslations("releases");
  const format = useFormatter();
  const refusalWord = useRefusalWord();
  const update = useQuery({ queryKey: ROLLOUT_KEYS.board(deviceId), queryFn: () => api<BoardUpdate>(`/rollouts/${deviceId}`) });
  const [pressed, setPressed] = useState<string | null>(null);
  const offer = useOffer();
  const held = update.data;

  let body: ReactNode;
  if (!held) {
    body = update.isError ? (
      <p className="m-0 text-kumo-subtle">{t("cardFailed")}</p>
    ) : (
      <>
        <SkeletonLine minWidth={40} maxWidth={80} />
        <SkeletonLine minWidth={30} maxWidth={70} />
      </>
    );
  } else if (!held.enabled) {
    body = <Quiet>{t("cardOff")}</Quiet>;
  } else if (held.newest.length === 0) {
    body = <Quiet>{t("cardNone")}</Quiet>;
  } else {
    body = (
      <ul className="m-0 flex list-none flex-col p-0">
        {held.newest.map((one) => {
          return (
            <li key={one.release.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-kumo-hairline py-2.5 first:pt-0 last:border-0 last:pb-0">
              <span className="flex min-w-0 grow basis-56 flex-col gap-0.5">
                <span className="flex flex-wrap items-baseline gap-x-2">
                  <span className="text-kumo-subtle">{r(`kind_${one.release.kind}`)}</span>
                  <Link href={`/releases/${one.release.id}`} className="font-mono font-medium text-kumo-link hover:underline">
                    {one.release.version}
                  </Link>
                </span>
                <span className="truncate text-sm text-kumo-subtle">
                  {one.note ?? t("cardSentAt", { at: format.dateTime(new Date(one.createdAt), { dateStyle: "short", timeStyle: "short" }) })}
                </span>
              </span>
              {one.refusal === null ? (
                <Button
                  variant="secondary"
                  size="sm"
                  icon={ArrowsClockwiseIcon}
                  loading={offer.isPending && pressed === one.release.id}
                  disabled={offer.isPending && pressed !== one.release.id}
                  onClick={() => {
                    setPressed(one.release.id);
                    offer.mutate({ releaseId: one.release.id, deviceIds: [deviceId] });
                  }}
                >
                  {t("update")}
                </Button>
              ) : one.refusal === "RELEASE_ALREADY_RUNNING" ? (
                <StatePill tone="good">{refusalWord(one.refusal)}</StatePill>
              ) : (
                <span className="text-sm text-kumo-subtle">{refusalWord(one.refusal)}</span>
              )}
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <LayerCard>
      <LayerCard.Secondary>{t("cardTitle")}</LayerCard.Secondary>
      <LayerCard.Primary className="flex flex-col gap-3">
        {body}
        {held?.offer ? <OfferBanner offer={held.offer} /> : null}
        {held?.enabled && held.newest.some((one) => one.refusal === null) ? <p className="m-0 text-sm text-pretty text-kumo-subtle">{t("cardLead")}</p> : null}
      </LayerCard.Primary>
    </LayerCard>
  );
}

function Quiet({ children }: { children: ReactNode }) {
  return (
    <p className="m-0 flex items-center gap-2 text-pretty text-kumo-subtle">
      <InfoIcon size={16} className="shrink-0" aria-hidden />
      {children}
    </p>
  );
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

/** The boards of a release's chip and board: what each runs, how this release's offer to it stands, and the boards
 *  chosen or every board that may take it, offered at once (KEHOACH 10.10, 10.12). */
export function ReleaseRollout({ releaseId, kind }: { releaseId: string; kind: ReleaseKind }) {
  const t = useTranslations("rollouts");
  const format = useFormatter();
  const refusalWord = useRefusalWord();
  const reasonOf = useOtaReason();
  const [typed, setTyped] = useState("");
  const [show, setShow] = useState("");
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const search = useSettled(typed.trim());
  const filter = new URLSearchParams(Object.entries({ search, show }).filter(([, value]) => value !== "")).toString();
  const boards = useInfiniteQuery({
    queryKey: ROLLOUT_KEYS.ofRelease(releaseId, filter),
    initialPageParam: 0,
    queryFn: ({ pageParam }) => {
      const query = new URLSearchParams(filter);
      query.set("skip", String(pageParam));
      query.set("take", String(kPage));
      return api<Page<ReleaseBoardRow>>(`/releases/${releaseId}/boards?${query.toString()}`);
    },
    getNextPageParam: (last, pages) => {
      const shown = pages.reduce((sum, one) => sum + one.rows.length, 0);
      return shown < last.total ? shown : undefined;
    },
  });
  const counts = useQuery({
    queryKey: ROLLOUT_KEYS.ofRelease(releaseId, "counts"),
    queryFn: () => api<Record<"all" | "offerable" | (typeof ROLLOUT_SHOWS)[number], number>>(`/releases/${releaseId}/boards/counts`),
  });
  const notify = useNotify();
  const offer = useOffer(() => setChosen(new Set()));
  const everyOne = useMutation({
    mutationFn: async () => {
      const ids: string[] = [];
      for (let skip = 0; ids.length < kBatch; skip += kPageMax) {
        const page = await api<Page<ReleaseBoardRow>>(`/releases/${releaseId}/boards?show=offerable&skip=${skip}&take=${kPageMax}`);
        ids.push(...page.rows.map((row) => row.deviceId));
        if (page.rows.length === 0 || skip + page.rows.length >= page.total) {
          break;
        }
      }
      return ids.slice(0, kBatch);
    },
    onSuccess: (deviceIds) => offer.mutate({ releaseId, deviceIds }),
    onError: notify.failed,
  });
  useEffect(() => setChosen(new Set()), [filter]);

  const rows = boards.data?.pages.flatMap((page) => page.rows);
  const first = boards.data?.pages[0];
  const tally = counts.data;
  const columns: Column<ReleaseBoardRow>[] = [
    { id: "board", header: t("colBoard"), priority: 1, truncate: true, card: (row) => row.name ?? row.deviceId, cell: (row) => <BoardCell name={row.name} deviceId={row.deviceId} /> },
    {
      id: "runs",
      header: kind === "MODELS" ? t("colRunsModels") : t("colRunsFirmware"),
      priority: 2,
      cell: (row) => <span className="font-mono text-sm whitespace-nowrap">{(kind === "MODELS" ? row.modelsVersion : row.fwVersion) ?? "—"}</span>,
    },
    {
      id: "state",
      header: t("colState"),
      priority: 1,
      card: (row) => (row.offer ? t(`state_${row.offer.state}`) : row.refusal ? refusalWord(row.refusal) : t("offerable")),
      cell: (row) =>
        row.offer && row.refusal !== "RELEASE_ALREADY_RUNNING" ? (
          <OfferPill offer={row.offer} />
        ) : row.refusal === "RELEASE_ALREADY_RUNNING" ? (
          <StatePill tone="good">{refusalWord(row.refusal)}</StatePill>
        ) : (
          <span className="text-sm text-kumo-subtle">{row.refusal ? refusalWord(row.refusal) : t("offerable")}</span>
        ),
    },
    {
      id: "reason",
      header: t("colReason"),
      priority: 2,
      truncate: true,
      card: (row) => (row.offer?.reason ? reasonOf(row.offer.reason) : ""),
      cell: (row) => <span className="text-sm text-kumo-subtle">{row.offer?.reason ? reasonOf(row.offer.reason) : "—"}</span>,
    },
    {
      id: "offered",
      header: t("colOffered"),
      priority: 3,
      cell: (row) =>
        row.offer ? (
          <span className="whitespace-nowrap tabular-nums">{format.dateTime(new Date(row.offer.offeredAt), { dateStyle: "short", timeStyle: "short" })}</span>
        ) : (
          <span className="text-kumo-subtle">—</span>
        ),
    },
  ];

  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="m-0 text-base font-semibold">{t("releaseTitle")}</h2>
        {tally && tally.offerable > 0 ? (
          <Button variant="secondary" size="sm" icon={ArrowsClockwiseIcon} loading={everyOne.isPending || (offer.isPending && chosen.size === 0)} onClick={() => everyOne.mutate()}>
            {t("offerEvery", { count: tally.offerable })}
          </Button>
        ) : null}
      </div>
      <FilterBar
        search={{ value: typed, onChange: setTyped, placeholder: t("boardSearchHint") }}
        filters={[
          {
            key: "show",
            label: t("show"),
            value: show,
            onChange: setShow,
            items: { "": t("showAll"), offerable: t("showOfferable"), active: t("showActive"), done: t("showDone"), failed: t("showFailed") },
            counts: tally ? { "": tally.all, offerable: tally.offerable, active: tally.active, done: tally.done, failed: tally.failed } : undefined,
          },
        ]}
      />
      <DataTable
        id={`release-boards-${kind}`}
        columns={columns}
        rows={rows}
        keyOf={(row) => row.deviceId}
        pending={boards.isPending}
        failed={boards.isError}
        onRetry={() => void boards.refetch()}
        empty={filter ? t("boardsNoMatch") : t("boardsEmpty")}
        emptyHint={filter ? undefined : t("boardsEmptyHint")}
        selectable
        chosen={chosen}
        onChosenChange={setChosen}
        bulk={(picked) => (
          <Button variant="primary" size="sm" icon={ArrowsClockwiseIcon} loading={offer.isPending} className="ms-auto" onClick={() => offer.mutate({ releaseId, deviceIds: picked.map((row) => row.deviceId) })}>
            {t("offerChosen", { count: picked.length })}
          </Button>
        )}
        cardLead="board"
        cardTrailing="state"
        rowHref={(row) => `/devices/${row.deviceId}`}
        paging={
          first
            ? {
                shown: rows?.length ?? 0,
                total: first.total,
                onMore: boards.hasNextPage ? () => void boards.fetchNextPage() : undefined,
                loading: boards.isFetchingNextPage,
              }
            : undefined
        }
      />
    </section>
  );
}
