"use client";

import { Button } from "@cloudflare/kumo";
import { PlusIcon } from "@phosphor-icons/react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import { Suspense, useEffect, useState } from "react";

import { DatasetRecord } from "@/components/datasets/dataset-record";
import {
  BuildPill,
  DATASET_KEYS,
  DATASET_STATES,
  DatasetStatePill,
  useLength,
  type DatasetRow,
  type DatasetState,
} from "@/components/datasets/shared";
import { DataTable, type Column } from "@/components/tables/data-table";
import { FilterBar, useSettled } from "@/components/ui/filter-bar";
import { PageHeader, RecordDialog } from "@/components/ui/page";
import { useRouter } from "@/i18n/navigation";
import { api } from "@/lib/api";
import type { Page } from "@/lib/socket";
import { useUrlState } from "@/lib/url-state";

const kPage = 50;
const DEFAULTS = { q: "", state: "", dataset: "" };

function Datasets() {
  const t = useTranslations("datasets");
  const format = useFormatter();
  const length = useLength();
  const router = useRouter();
  const [url, setUrl] = useUrlState(DEFAULTS);
  const [typed, setTyped] = useState(url.q);
  const settled = useSettled(typed.trim());

  useEffect(() => {
    if (settled !== url.q) {
      setUrl({ q: settled });
    }
  }, [settled, url.q, setUrl]);

  const filter = new URLSearchParams(Object.entries({ search: url.q, state: url.state }).filter(([, value]) => value !== ""));
  const key = filter.toString();
  const datasets = useInfiniteQuery({
    queryKey: DATASET_KEYS.list(key),
    initialPageParam: 0,
    queryFn: ({ pageParam }) => {
      const query = new URLSearchParams(key);
      query.set("skip", String(pageParam));
      query.set("take", String(kPage));
      return api<Page<DatasetRow>>(`/datasets?${query.toString()}`);
    },
    getNextPageParam: (last, pages) => {
      const shown = pages.reduce((sum, one) => sum + one.rows.length, 0);
      return shown < last.total ? shown : undefined;
    },
  });
  const counts = useQuery({
    queryKey: DATASET_KEYS.counts,
    queryFn: () => api<Record<DatasetState | "all", number>>("/datasets/counts"),
  });
  const rows = datasets.data?.pages.flatMap((page) => page.rows);
  const first = datasets.data?.pages[0];
  const tally = counts.data;
  const filtered = url.q !== "" || url.state !== "";

  const columns: Column<DatasetRow>[] = [
    {
      id: "dataset",
      header: t("dataset"),
      priority: 1,
      card: (row) => row.folder,
      cell: (row) => (
        <span className="flex min-w-0 flex-col">
          <span className="truncate font-mono font-medium">{row.folder}</span>
          {row.note ? <span className="truncate text-sm text-kumo-subtle">{row.note}</span> : null}
        </span>
      ),
    },
    {
      id: "state",
      header: t("state"),
      priority: 1,
      cell: (row) => <DatasetStatePill withdrawn={row.withdrawnAt !== null} />,
    },
    {
      id: "roles",
      header: t("roles"),
      priority: 2,
      cell: (row) => (
        <span className="whitespace-nowrap tabular-nums">
          {row.roles
            .map((one) =>
              t("roleShort", {
                role: t(`role_${one.role}`),
                count: one.items,
              }),
            )
            .join(" · ")}
        </span>
      ),
    },
    {
      id: "speakers",
      header: t("speakers"),
      priority: 2,
      numeric: true,
      cell: (row) => format.number(row.speakers),
    },
    {
      id: "length",
      header: t("length"),
      priority: 3,
      numeric: true,
      cell: (row) => <span className="whitespace-nowrap">{length(row.seconds)}</span>,
    },
    {
      id: "build",
      header: t("lastBuild"),
      priority: 3,
      cell: (row) => (row.lastBuild ? <BuildPill status={row.lastBuild.status} /> : <span className="text-kumo-subtle">{t("noBuild")}</span>),
    },
    {
      id: "created",
      header: t("created"),
      priority: 3,
      cell: (row) => (
        <span className="whitespace-nowrap">
          {format.dateTime(new Date(row.createdAt), {
            dateStyle: "short",
            timeStyle: "short",
          })}
        </span>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title={t("title")}
        description={t("lead")}
        actions={
          <Button variant="primary" icon={PlusIcon} onClick={() => router.push("/datasets/new")}>
            {t("create")}
          </Button>
        }
      />
      <FilterBar
        search={{
          value: typed,
          onChange: setTyped,
          placeholder: t("searchHint"),
        }}
        filters={[
          {
            key: "state",
            label: t("state"),
            value: url.state,
            onChange: (next) => setUrl({ state: next }),
            items: {
              "": t("stateAll"),
              ...Object.fromEntries(DATASET_STATES.map((state) => [state, t(`state_${state}`)])),
            },
            counts: tally
              ? {
                  "": tally.all,
                  ...Object.fromEntries(DATASET_STATES.map((state) => [state, tally[state]])),
                }
              : undefined,
          },
        ]}
      />
      <DataTable
        id="datasets"
        columns={columns}
        rows={rows}
        keyOf={(row) => row.id}
        pending={datasets.isPending}
        failed={datasets.isError}
        onRetry={() => void datasets.refetch()}
        empty={filtered ? t("noMatch") : t("empty")}
        emptyHint={filtered ? t("noMatchHint") : t("emptyHint")}
        cardLead="dataset"
        cardTrailing="state"
        onRowClick={(row) => setUrl({ dataset: row.id })}
        paging={
          first
            ? {
                shown: rows?.length ?? 0,
                total: first.total,
                exact: first.totalIsExact,
                onMore: datasets.hasNextPage ? () => void datasets.fetchNextPage() : undefined,
                loading: datasets.isFetchingNextPage,
              }
            : undefined
        }
      />
      {url.dataset ? (
        <DatasetRecord id={url.dataset}>{(parts) => <RecordDialog parts={parts} onClose={() => setUrl({ dataset: "" })} />}</DatasetRecord>
      ) : null}
    </>
  );
}

/** Every dataset frozen on the web, newest first, as face attendance's lists: search, a state filter with its counts
 *  (KEHOACH 10.9, 10.12). */
export default function DatasetsPage() {
  return (
    <Suspense>
      <Datasets />
    </Suspense>
  );
}
