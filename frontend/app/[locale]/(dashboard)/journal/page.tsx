"use client";

import { Button, Empty, LayerCard } from "@cloudflare/kumo";
import { NotebookIcon, TagIcon } from "@phosphor-icons/react";
import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { Suspense, useEffect, useMemo, useState } from "react";

import { useActivityOptions } from "@/components/activities/shared";
import { useDayName } from "@/components/captures/capture-grid";
import { NO_ACTIVITY } from "@/components/captures/shared";
import { EntryCard } from "@/components/journal/entry-card";
import type { Entry, EntryCounts, EntryPage, EntryState } from "@/components/journal/shared";
import { PagingRow } from "@/components/tables/data-table";
import { Failed } from "@/components/ui/failed";
import { FilterBar, useSettled } from "@/components/ui/filter-bar";
import { PageHeader } from "@/components/ui/page";
import { SkeletonLine } from "@/components/ui/skeleton";
import { useRouter } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { dayOf } from "@/lib/format";
import { ENTRY_KEYS } from "@/lib/socket";
import { useUrlState } from "@/lib/url-state";

const kPage = 24;
const kSkeletons = 4;
const STATES: EntryState[] = ["DONE", "OPEN", "STOPPED", "TIMEOUT"];
const DEFAULTS = { q: "", activity: "", state: "", deviceId: "", from: "", to: "" };
const GRID = "m-0 grid list-none gap-3 p-0 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4";

/** Entries in the api's order, cut into days. */
function daysOf(rows: Entry[]): { key: string; rows: Entry[] }[] {
  const days: { key: string; rows: Entry[] }[] = [];
  for (const row of rows) {
    const key = dayOf(row.startedAt);
    const last = days.at(-1);
    if (last?.key === key) {
      last.rows.push(row);
    } else {
      days.push({ key, rows: [row] });
    }
  }
  return days;
}

function JournalList() {
  const t = useTranslations("journal");
  const dayName = useDayName();
  const router = useRouter();
  const [url, setUrl] = useUrlState(DEFAULTS);
  const [typed, setTyped] = useState(url.q);
  const settled = useSettled(typed.trim());
  const options = useActivityOptions();

  useEffect(() => {
    if (settled !== url.q) {
      setUrl({ q: settled });
    }
  }, [settled, url.q, setUrl]);

  const filter = useMemo(() => {
    const query = new URLSearchParams(url.q ? { search: url.q } : {});
    for (const key of ["activity", "state", "deviceId", "from", "to"] as const) {
      if (url[key]) {
        query.set(key, url[key]);
      }
    }
    return query.toString();
  }, [url.q, url.activity, url.state, url.deviceId, url.from, url.to]);

  const entries = useInfiniteQuery({
    queryKey: ENTRY_KEYS.list(filter),
    initialPageParam: "",
    queryFn: ({ pageParam }) => {
      const query = new URLSearchParams(filter);
      query.set("take", String(kPage));
      if (pageParam) {
        query.set("cursor", pageParam);
      }
      return api<EntryPage>(`/journal?${query.toString()}`);
    },
    getNextPageParam: (last) => last.next ?? undefined,
  });
  const counts = useQuery({ queryKey: ENTRY_KEYS.counts(filter), queryFn: () => api<EntryCounts>(`/journal/counts?${filter}`), placeholderData: keepPreviousData });
  const rows = entries.data?.pages.flatMap((page) => page.rows) ?? [];
  const first = entries.data?.pages[0];
  const tally = counts.data;
  const filtered = Object.values(url).some((value) => value !== "");
  const kinds = Object.fromEntries([...(options.data ?? []).map((one) => [one.key, one.name]), ...(tally?.activities ?? []).map((one) => [one.key, one.name])]);
  const boards = Object.fromEntries((tally?.devices ?? []).map((one) => [one.deviceId, one.name ?? one.deviceId]));
  if (url.deviceId && !boards[url.deviceId]) {
    boards[url.deviceId] = url.deviceId;
  }

  return (
    <>
      <PageHeader
        title={t("title")}
        description={t("lead")}
        actions={
          tally && tally.loose > 0 ? (
            <Button variant="secondary" icon={TagIcon} onClick={() => router.push(`/captures?activity=${NO_ACTIVITY}`)}>
              {t("loose", { count: tally.loose })}
            </Button>
          ) : undefined
        }
      />
      <div className="flex flex-col gap-4">
        <FilterBar
          search={{ value: typed, onChange: setTyped, placeholder: t("searchHint") }}
          range={{ from: url.from, to: url.to, onFrom: (next) => setUrl({ from: next }), onTo: (next) => setUrl({ to: next }) }}
          filters={[
            {
              key: "activity",
              label: t("filterActivity"),
              value: url.activity,
              onChange: (next) => setUrl({ activity: next }),
              items: { "": t("activityAll"), ...kinds },
              counts: tally ? Object.fromEntries(tally.activities.map((one) => [one.key, one.count])) : undefined,
            },
            {
              key: "state",
              label: t("filterState"),
              value: url.state,
              onChange: (next) => setUrl({ state: next }),
              items: { "": t("stateAll"), ...Object.fromEntries(STATES.map((state) => [state, t(`state_${state}`)])) },
              counts: tally?.states,
            },
            {
              key: "deviceId",
              label: t("filterBoard"),
              value: url.deviceId,
              onChange: (next) => setUrl({ deviceId: next }),
              items: { "": t("boardAll"), ...boards },
              counts: tally ? Object.fromEntries(tally.devices.map((one) => [one.deviceId, one.count])) : undefined,
              searchable: true,
            },
          ]}
        />
        {entries.isError ? (
          <Failed onRetry={() => void entries.refetch()} error={entries.error} />
        ) : entries.isPending ? (
          <ul className={GRID}>
            {Array.from({ length: kSkeletons }, (_, at) => (
              <li key={at} className="flex flex-col gap-3 rounded-lg border border-kumo-line p-3">
                <SkeletonLine minWidth={40} maxWidth={70} />
                <div className="w-full rounded-lg bg-kumo-tint" style={{ aspectRatio: "3 / 4" }} />
                <SkeletonLine minWidth={50} maxWidth={90} />
              </li>
            ))}
          </ul>
        ) : rows.length === 0 ? (
          <LayerCard className="p-0">
            <Empty
              icon={<NotebookIcon size={40} className="text-kumo-inactive" />}
              title={t(filtered ? "noMatch" : "empty")}
              description={t(filtered ? "noMatchHint" : "emptyHint")}
              className="py-12"
            />
          </LayerCard>
        ) : (
          <>
            {daysOf(rows).map((day) => (
              <section key={day.key} aria-label={dayName(day.key)} className="flex flex-col gap-3">
                <h2 className="m-0 flex items-baseline justify-between gap-2 text-sm font-semibold">
                  <span className="first-letter:uppercase">{dayName(day.key)}</span>
                  <span className="font-normal text-kumo-subtle tabular-nums">{t("dayCount", { count: day.rows.length })}</span>
                </h2>
                <ul className={GRID}>
                  {day.rows.map((entry) => (
                    <li key={entry.id} className="min-w-0">
                      <EntryCard entry={entry} />
                    </li>
                  ))}
                </ul>
              </section>
            ))}
            {first ? (
              <PagingRow
                paging={{
                  shown: rows.length,
                  total: first.total,
                  exact: first.totalIsExact,
                  onMore: entries.hasNextPage ? () => void entries.fetchNextPage() : undefined,
                  loading: entries.isFetchingNextPage,
                }}
              />
            ) : null}
          </>
        )}
      </div>
    </>
  );
}

/** Pieces of work by day, newest first, searched, filtered and paged by the api (KEHOACH 10.12, 10.17). */
export default function JournalPage() {
  return (
    <Suspense>
      <JournalList />
    </Suspense>
  );
}
