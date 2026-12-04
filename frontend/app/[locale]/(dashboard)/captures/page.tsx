"use client";

import { CheckCircleIcon } from "@phosphor-icons/react";
import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { Suspense, useEffect, useMemo, useState } from "react";

import { CaptureGrid } from "@/components/captures/capture-grid";
import { useClassName, useClassesMatching, type CaptureCounts, type CapturePage } from "@/components/captures/shared";
import { FilterBar, useSettled } from "@/components/ui/filter-bar";
import { AsideCard, PageHeader, PageLayout, StatList } from "@/components/ui/page";
import { StatePill, type Tone } from "@/components/ui/pill";
import { SkeletonLine } from "@/components/ui/skeleton";
import { api } from "@/lib/api";
import { useSession } from "@/lib/auth";
import { CAPTURE_KEYS, useLinkState, type LinkState } from "@/lib/socket";
import { useUrlState } from "@/lib/url-state";

const kPage = 40;
const DEFAULTS = { q: "", deviceId: "", kind: "", label: "", from: "", to: "" };
const LINK_TONE: Record<LinkState, Tone> = { connecting: "idle", live: "good", down: "waiting" };

function upperFirst(text: string): string {
  return text.charAt(0).toLocaleUpperCase() + text.slice(1);
}

/** Every capture somebody may see as a grid of pictures, searched, filtered and paged by the api (KEHOACH 10.12). */
function CapturesList() {
  const t = useTranslations("captures");
  const devices = useTranslations("devices");
  const { user } = useSession();
  const staff = user?.role !== "USER";
  const link = useLinkState();
  const nameOf = useClassName();
  const matching = useClassesMatching();
  const [url, setUrl] = useUrlState(DEFAULTS);
  const [typed, setTyped] = useState(url.q);
  const settled = useSettled(typed.trim());

  useEffect(() => {
    if (settled !== url.q) {
      setUrl({ q: settled });
    }
  }, [settled, url.q, setUrl]);

  const filter = useMemo(() => {
    const query = new URLSearchParams();
    if (url.q) {
      query.set("search", url.q);
      const labels = matching(url.q);
      if (labels.length > 0) {
        query.set("labels", labels.join(","));
      }
    }
    for (const key of ["deviceId", "label", "from", "to"] as const) {
      if (url[key]) {
        query.set(key, url[key]);
      }
    }
    if (url.kind) {
      query.set("mode", url.kind);
    }
    return query.toString();
  }, [url, matching]);

  const captures = useInfiniteQuery({
    queryKey: CAPTURE_KEYS.list(filter),
    initialPageParam: "",
    queryFn: ({ pageParam }) => {
      const query = new URLSearchParams(filter);
      query.set("take", String(kPage));
      if (pageParam) {
        query.set("cursor", pageParam);
      }
      return api<CapturePage>(`/captures?${query.toString()}`);
    },
    getNextPageParam: (last) => last.next ?? undefined,
  });
  const counts = useQuery({
    queryKey: CAPTURE_KEYS.counts(filter),
    queryFn: () => api<CaptureCounts>(`/captures/counts?${filter}`),
    placeholderData: keepPreviousData,
  });

  const rows = captures.data?.pages.flatMap((page) => page.rows);
  const first = captures.data?.pages[0];
  const tally = counts.data;
  const filtered = Object.entries(url).some(([, value]) => value !== "");
  const boards = Object.fromEntries((tally?.devices ?? []).map((one) => [one.deviceId, one.name ?? one.deviceId]));
  if (url.deviceId && !boards[url.deviceId]) {
    boards[url.deviceId] = url.deviceId;
  }
  const labels = Object.fromEntries(
    Object.keys(tally?.labels ?? {})
      .map((name) => [name, upperFirst(nameOf(name))] as const)
      .sort(([, left], [, right]) => left.localeCompare(right)),
  );
  if (url.label && !labels[url.label]) {
    labels[url.label] = upperFirst(nameOf(url.label));
  }

  return (
    <>
      <PageHeader
        title={t("title")}
        description={staff ? t("lead") : t("leadUser")}
        meta={<StatePill tone={LINK_TONE[link]}>{devices(`link_${link}`)}</StatePill>}
      />

      <PageLayout
        aside={
          <AsideCard title={t("totalsTitle")}>
            {tally ? (
              <StatList
                stats={[
                  { key: "captures", label: t("totalCaptures"), value: tally.total },
                  { key: "boxes", label: t("totalBoxes"), value: tally.boxes },
                ]}
              />
            ) : (
              <div className="flex flex-col gap-3">
                <SkeletonLine minWidth={50} maxWidth={90} />
                <SkeletonLine minWidth={50} maxWidth={90} />
              </div>
            )}
          </AsideCard>
        }
        extra={
          <AsideCard title={t("waitingTitle")}>
            {!tally ? (
              <SkeletonLine minWidth={45} maxWidth={85} />
            ) : tally.waiting.length === 0 ? (
              <p className="m-0 flex items-center gap-2.5 text-kumo-subtle">
                <CheckCircleIcon size={18} weight="fill" className="shrink-0 text-kumo-success" aria-hidden />
                {t("waitingNone")}
              </p>
            ) : (
              <div className="flex flex-col gap-2">
                <p className="m-0 text-sm text-pretty text-kumo-subtle">{t("waitingHint")}</p>
                <StatList
                  stats={tally.waiting.map((one) => ({
                    key: one.deviceId,
                    label: one.name ?? one.deviceId,
                    value: t("waitingCount", { count: one.count }),
                    href: `/devices/${one.deviceId}`,
                  }))}
                />
              </div>
            )}
          </AsideCard>
        }
      >
        <FilterBar
          search={{ value: typed, onChange: setTyped, placeholder: t("searchHint") }}
          range={{ from: url.from, to: url.to, onFrom: (next) => setUrl({ from: next }), onTo: (next) => setUrl({ to: next }) }}
          filters={[
            {
              key: "deviceId",
              label: t("filterBoard"),
              value: url.deviceId,
              onChange: (next) => setUrl({ deviceId: next }),
              items: { "": t("boardAll"), ...boards },
              counts: tally
                ? { "": tally.devices.reduce((sum, one) => sum + one.count, 0), ...Object.fromEntries(tally.devices.map((one) => [one.deviceId, one.count])) }
                : undefined,
              searchable: true,
            },
            {
              key: "kind",
              label: t("filterMode"),
              value: url.kind,
              onChange: (next) => setUrl({ kind: next }),
              items: { "": t("modeAll"), PHOTO: t("modePHOTO"), JOURNAL: t("modeJOURNAL") },
              counts: tally ? { "": tally.modes.PHOTO + tally.modes.JOURNAL, ...tally.modes } : undefined,
            },
            {
              key: "label",
              label: t("filterLabel"),
              value: url.label,
              onChange: (next) => setUrl({ label: next }),
              items: { "": t("labelAll"), ...labels },
              counts: tally ? tally.labels : undefined,
              searchable: true,
            },
          ]}
        />
        <CaptureGrid
          rows={rows}
          pending={captures.isPending}
          failed={captures.isError}
          onRetry={() => void captures.refetch()}
          empty={filtered ? t("noMatch") : t("empty")}
          emptyHint={filtered ? t("noMatchHint") : t("emptyHint")}
          paging={
            first
              ? {
                  shown: rows?.length ?? 0,
                  total: first.total,
                  exact: first.totalIsExact,
                  onMore: captures.hasNextPage ? () => void captures.fetchNextPage() : undefined,
                  loading: captures.isFetchingNextPage,
                }
              : undefined
          }
        />
      </PageLayout>
    </>
  );
}

export default function CapturesPage() {
  return (
    <Suspense>
      <CapturesList />
    </Suspense>
  );
}
