"use client";

import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import { Suspense, useEffect, useState } from "react";

import { CHIP_NAME, CHIPS } from "@/components/devices/shared";
import { ReleaseRecord } from "@/components/releases/release-record";
import {
  RELEASE_KEYS,
  RELEASE_KINDS,
  ReleaseTarget,
  sourceDetail,
  useBytes,
  useSourceName,
  type ReleaseKind,
  type ReleaseRow,
} from "@/components/releases/shared";
import { DataTable, type Column } from "@/components/tables/data-table";
import { FilterBar, useSettled } from "@/components/ui/filter-bar";
import { PageHeader, RecordDialog } from "@/components/ui/page";
import { api } from "@/lib/api";
import { cn } from "@/lib/cn";
import type { Page } from "@/lib/socket";
import { useUrlState } from "@/lib/url-state";

type Counts = Record<"all" | ReleaseKind | (typeof CHIPS)[number], number>;

const kPage = 50;
const DEFAULTS = { q: "", kind: "", chip: "", release: "" };

function Releases() {
  const t = useTranslations("releases");
  const format = useFormatter();
  const bytes = useBytes();
  const sourceName = useSourceName();
  const [url, setUrl] = useUrlState(DEFAULTS);
  const [typed, setTyped] = useState(url.q);
  const settled = useSettled(typed.trim());

  useEffect(() => {
    if (settled !== url.q) {
      setUrl({ q: settled });
    }
  }, [settled, url.q, setUrl]);

  const filter = new URLSearchParams(Object.entries({ search: url.q, kind: url.kind, chip: url.chip }).filter(([, value]) => value !== ""));
  const key = filter.toString();
  const releases = useInfiniteQuery({
    queryKey: [...RELEASE_KEYS.list, key],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => {
      const query = new URLSearchParams(key);
      query.set("skip", String(pageParam));
      query.set("take", String(kPage));
      return api<Page<ReleaseRow>>(`/releases?${query.toString()}`);
    },
    getNextPageParam: (last, pages) => {
      const shown = pages.reduce((sum, one) => sum + one.rows.length, 0);
      return shown < last.total ? shown : undefined;
    },
  });
  const counts = useQuery({ queryKey: RELEASE_KEYS.counts, queryFn: () => api<Counts>("/releases/counts") });
  const rows = releases.data?.pages.flatMap((page) => page.rows);
  const first = releases.data?.pages[0];
  const tally = counts.data;

  const columns: Column<ReleaseRow>[] = [
    {
      id: "version",
      header: t("version"),
      priority: 1,
      truncate: true,
      card: (row) => row.version,
      cell: (row) => (
        <span className="flex min-w-0 flex-col">
          <span className="truncate font-mono font-medium">{row.version}</span>
          <span className="truncate text-sm text-kumo-subtle">{row.note ?? t("noNote")}</span>
        </span>
      ),
    },
    { id: "kind", header: t("kind"), priority: 1, cell: (row) => <span className="whitespace-nowrap">{t(`kind_${row.kind}`)}</span> },
    { id: "target", header: t("target"), priority: 2, cell: (row) => <ReleaseTarget chip={row.chip} board={row.board} /> },
    {
      id: "source",
      header: t("source"),
      priority: 2,
      truncate: true,
      card: (row) => [sourceName(row), row.machine].filter(Boolean).join(" · "),
      cell: (row) => (
        <span className="flex min-w-0 flex-col">
          <span className="truncate">{sourceName(row)}</span>
          <span className={cn("truncate text-sm text-kumo-subtle", row.machine && "font-mono")}>{sourceDetail(row)}</span>
        </span>
      ),
    },
    {
      id: "running",
      header: t("colRunning"),
      priority: 1,
      numeric: true,
      card: (row) => (row.running > 0 ? t("runningBoards", { count: row.running }) : ""),
      cell: (row) =>
        row.running > 0 ? (
          <span className="font-medium whitespace-nowrap text-kumo-success">{t("runningBoards", { count: row.running })}</span>
        ) : (
          <span className="text-kumo-subtle">—</span>
        ),
    },
    { id: "size", header: t("size"), priority: 3, numeric: true, cell: (row) => <span className="whitespace-nowrap">{bytes(row.sizeBytes)}</span> },
    {
      id: "created",
      header: t("created"),
      priority: 2,
      cell: (row) => <span className="whitespace-nowrap tabular-nums">{format.dateTime(new Date(row.createdAt), { dateStyle: "short", timeStyle: "short" })}</span>,
    },
  ];

  return (
    <>
      <PageHeader title={t("title")} description={t("lead")} />
      <FilterBar
        search={{ value: typed, onChange: setTyped, placeholder: t("searchHint") }}
        filters={[
          {
            key: "kind",
            label: t("kind"),
            value: url.kind,
            onChange: (next) => setUrl({ kind: next }),
            items: { "": t("kindAll"), ...Object.fromEntries(RELEASE_KINDS.map((one) => [one, t(`kind_${one}`)])) },
            counts: tally ? { "": tally.all, FIRMWARE: tally.FIRMWARE, MODELS: tally.MODELS, VISION: tally.VISION } : undefined,
          },
          {
            key: "chip",
            label: t("chip"),
            value: url.chip,
            onChange: (next) => setUrl({ chip: next }),
            items: { "": t("chipAll"), ...CHIP_NAME },
            counts: tally ? { "": tally.all, esp32s3: tally.esp32s3, esp32s31: tally.esp32s31 } : undefined,
          },
        ]}
      />
      <DataTable
        id="releases"
        columns={columns}
        rows={rows}
        keyOf={(row) => row.id}
        pending={releases.isPending}
        failed={releases.isError}
        onRetry={() => void releases.refetch()}
        empty={key ? t("noMatch") : t("empty")}
        emptyHint={key ? t("noMatchHint") : t("emptyHint")}
        cardLead="version"
        cardTrailing="kind"
        onRowClick={(row) => setUrl({ release: row.id })}
        paging={
          first
            ? {
                shown: rows?.length ?? 0,
                total: first.total,
                exact: first.totalIsExact,
                onMore: releases.hasNextPage ? () => void releases.fetchNextPage() : undefined,
                loading: releases.isFetchingNextPage,
              }
            : undefined
        }
      />
      {url.release ? (
        <ReleaseRecord id={url.release}>{(parts) => <RecordDialog parts={parts} onClose={() => setUrl({ release: "" })} />}</ReleaseRecord>
      ) : null}
    </>
  );
}

/** Firmware and models images machines sent for OTA, read-only, searched, filtered and paged by the api (KEHOACH 10.10, 10.12). */
export default function ReleasesPage() {
  return (
    <Suspense>
      <Releases />
    </Suspense>
  );
}
