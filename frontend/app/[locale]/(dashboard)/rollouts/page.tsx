"use client";

import { Button } from "@cloudflare/kumo";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import { Suspense, useEffect, useState } from "react";

import { BoardCell, OfferPill, ROLLOUT_SHOWS, useOtaReason, type RolloutRow } from "@/components/releases/rollout";
import { DataTable, type Column } from "@/components/tables/data-table";
import { FilterBar, useSettled } from "@/components/ui/filter-bar";
import { AsideCard, PageHeader, PageLayout } from "@/components/ui/page";
import { Link } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { ROLLOUT_KEYS, type Page } from "@/lib/socket";
import { useUrlState } from "@/lib/url-state";

type Counts = Record<"all" | (typeof ROLLOUT_SHOWS)[number], number>;

const kPage = 50;
// The right column names a few failed boards and leaves the rest to the filter (KEHOACH 10.12).
const kFewFailed = 5;
const DEFAULTS = { q: "", show: "" };

function FailedBoards({ total, onAll }: { total: number; onAll: () => void }) {
  const t = useTranslations("rollouts");
  const reasonOf = useOtaReason();
  const few = useQuery({
    queryKey: ROLLOUT_KEYS.list(`few:failed`),
    queryFn: () => api<Page<RolloutRow>>(`/rollouts?show=failed&take=${kFewFailed}`),
  });
  return (
    <AsideCard title={t("asideFailed")}>
      <div className="flex flex-col gap-2">
        <ul className="-my-1 m-0 flex list-none flex-col p-0">
          {(few.data?.rows ?? []).map((row) => (
            <li key={row.deviceId} className="flex flex-col gap-0.5 border-b border-kumo-hairline py-2 last:border-0">
              <span className="flex items-center justify-between gap-3">
                <Link href={`/devices/${row.deviceId}`} className="min-w-0 truncate text-kumo-link hover:underline">
                  {row.name ?? row.deviceId}
                </Link>
                <OfferPill offer={row.offer} />
              </span>
              {row.offer.reason ? <span className="text-sm text-pretty text-kumo-subtle">{reasonOf(row.offer.reason)}</span> : null}
            </li>
          ))}
        </ul>
        {total > kFewFailed ? (
          <Button variant="ghost" size="sm" className="self-start" onClick={onAll}>
            {t("asideFailedAll", { count: total })}
          </Button>
        ) : null}
      </div>
    </AsideCard>
  );
}

function Rollouts() {
  const t = useTranslations("rollouts");
  const r = useTranslations("releases");
  const format = useFormatter();
  const reasonOf = useOtaReason();
  const [url, setUrl] = useUrlState(DEFAULTS);
  const [typed, setTyped] = useState(url.q);
  const settled = useSettled(typed.trim());

  useEffect(() => {
    if (settled !== url.q) {
      setUrl({ q: settled });
    }
  }, [settled, url.q, setUrl]);

  const key = new URLSearchParams(Object.entries({ search: url.q, show: url.show }).filter(([, value]) => value !== "")).toString();
  const offers = useInfiniteQuery({
    queryKey: ROLLOUT_KEYS.list(key),
    initialPageParam: 0,
    queryFn: ({ pageParam }) => {
      const query = new URLSearchParams(key);
      query.set("skip", String(pageParam));
      query.set("take", String(kPage));
      return api<Page<RolloutRow>>(`/rollouts?${query.toString()}`);
    },
    getNextPageParam: (last, pages) => {
      const shown = pages.reduce((sum, one) => sum + one.rows.length, 0);
      return shown < last.total ? shown : undefined;
    },
  });
  const counts = useQuery({ queryKey: ROLLOUT_KEYS.counts, queryFn: () => api<Counts>("/rollouts/counts") });
  const rows = offers.data?.pages.flatMap((page) => page.rows);
  const first = offers.data?.pages[0];
  const tally = counts.data;

  const columns: Column<RolloutRow>[] = [
    { id: "board", header: t("colBoard"), priority: 1, truncate: true, card: (row) => row.name ?? row.deviceId, cell: (row) => <BoardCell name={row.name} deviceId={row.deviceId} /> },
    {
      id: "release",
      header: t("colRelease"),
      priority: 1,
      card: (row) => `${r(`kind_${row.offer.release.kind}`)} ${row.offer.release.version}`,
      cell: (row) => (
        <span className="flex min-w-0 flex-col">
          <Link href={`/releases/${row.offer.release.id}`} className="truncate font-mono font-medium text-kumo-link hover:underline">
            {row.offer.release.version}
          </Link>
          <span className="truncate text-sm text-kumo-subtle">{r(`kind_${row.offer.release.kind}`)}</span>
        </span>
      ),
    },
    { id: "state", header: t("colState"), priority: 1, card: (row) => t(`state_${row.offer.state}`), cell: (row) => <OfferPill offer={row.offer} /> },
    {
      id: "reason",
      header: t("colReason"),
      priority: 1,
      truncate: true,
      card: (row) => (row.offer.reason ? reasonOf(row.offer.reason) : ""),
      cell: (row) => <span className="text-sm text-kumo-subtle">{row.offer.reason ? reasonOf(row.offer.reason) : "—"}</span>,
    },
    {
      id: "offered",
      header: t("colOffered"),
      priority: 2,
      cell: (row) => (
        <span className="flex min-w-0 flex-col">
          <span className="whitespace-nowrap tabular-nums">{format.dateTime(new Date(row.offer.offeredAt), { dateStyle: "short", timeStyle: "short" })}</span>
          <span className="truncate text-sm text-kumo-subtle">{row.offer.offeredBy?.name ?? t("byServer")}</span>
        </span>
      ),
    },
  ];

  return (
    <>
      <PageHeader title={t("title")} description={t("lead")} />
      <PageLayout aside={tally && tally.failed > 0 ? <FailedBoards total={tally.failed} onAll={() => setUrl({ show: "failed" })} /> : undefined}>
        <div className="flex flex-col gap-3">
          <FilterBar
            search={{ value: typed, onChange: setTyped, placeholder: t("searchHint") }}
            filters={[
              {
                key: "show",
                label: t("show"),
                value: url.show,
                onChange: (next) => setUrl({ show: next }),
                items: { "": t("showAll"), active: t("showActive"), done: t("showDone"), failed: t("showFailed") },
                counts: tally ? { "": tally.all, active: tally.active, done: tally.done, failed: tally.failed } : undefined,
              },
            ]}
          />
          <DataTable
            id="rollouts"
            columns={columns}
            rows={rows}
            keyOf={(row) => row.deviceId}
            pending={offers.isPending}
            failed={offers.isError}
            onRetry={() => void offers.refetch()}
            empty={key ? t("noMatch") : t("empty")}
            emptyHint={key ? undefined : t("emptyHint")}
            cardLead="board"
            cardTrailing="state"
            rowHref={(row) => `/devices/${row.deviceId}`}
            paging={
              first
                ? {
                    shown: rows?.length ?? 0,
                    total: first.total,
                    onMore: offers.hasNextPage ? () => void offers.fetchNextPage() : undefined,
                    loading: offers.isFetchingNextPage,
                  }
                : undefined
            }
          />
        </div>
      </PageLayout>
    </>
  );
}

/** Each board's newest offer, searched and filtered by how it stands, with the failed ones on the right (KEHOACH 10.10, 10.12). */
export default function RolloutsPage() {
  return (
    <Suspense>
      <Rollouts />
    </Suspense>
  );
}
