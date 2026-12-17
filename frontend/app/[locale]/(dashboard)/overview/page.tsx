"use client";

import { CaretRightIcon } from "@phosphor-icons/react";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";

import { LatestCaptureCard } from "@/components/captures/capture-grid";
import { useSeen } from "@/components/devices/shared";
import { useRanFor, useStepName, type Job } from "@/components/jobs/progress";
import { useSampleWords, type SampleRow } from "@/components/samples/shared";
import { Failed } from "@/components/ui/failed";
import { AllClear, CardTabs, HomeCard, PageHeader, PageLayout } from "@/components/ui/page";
import { SkeletonLine } from "@/components/ui/skeleton";
import { Link } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { useSession } from "@/lib/auth";
import { cn } from "@/lib/cn";
import { FEW_DEVICES, SAMPLE_KEYS, useDeviceCounts, useFewDevices, useReach, type DeviceRow, type Page } from "@/lib/socket";

// The date in the header turns over with the day, not with the minute.
const kClockMs = 60_000;
const kRereadMs = 10_000;

type PileKey = "pending" | "offline" | "review" | "running";

interface PileRow {
  key: string;
  href: string;
  name: string;
  /** A board's id or a job's goal, in the monospace face. */
  code?: string;
  detail?: string;
  aside: ReactNode;
}

interface Pile {
  label: string;
  /** The card's title when this pile is the only one the reader has. */
  alone: string;
  clear: string;
  total: number;
  rows: PileRow[];
  full: string;
}

interface Asked {
  key: PileKey;
  query: Pick<UseQueryResult, "isPending" | "isError" | "refetch">;
  /** Null until its rows arrive. */
  pile: Pile | null;
}

function SkeletonRows({ rows }: { rows: number }) {
  return (
    <ul aria-hidden className="m-0 flex list-none flex-col p-0">
      {Array.from({ length: rows }, (_, at) => (
        <li key={at} className="flex min-h-12 items-center justify-between gap-4 border-b border-kumo-hairline px-4 last:border-0">
          <SkeletonLine minWidth={45} maxWidth={45} />
          <SkeletonLine minWidth={15} maxWidth={15} />
        </li>
      ))}
    </ul>
  );
}

function PileList({ pile }: { pile: Pile }) {
  if (pile.rows.length === 0) {
    return <AllClear>{pile.clear}</AllClear>;
  }
  return (
    <ul className="m-0 flex list-none flex-col p-0 motion-enter">
      {pile.rows.map((row) => (
        <li key={row.key} className="border-b border-kumo-hairline last:border-0">
          <Link href={row.href} className="flex min-h-12 items-center gap-3 px-4 py-2 hover:bg-kumo-tint motion-press">
            <span className="flex min-w-0 flex-1 flex-col md:flex-row md:items-baseline md:gap-2">
              <span className="truncate">{row.name}</span>
              {row.code || row.detail ? (
                <span className="flex min-w-0 items-baseline text-sm text-kumo-subtle">
                  {row.code ? <span className="shrink-0 font-mono">{row.code}</span> : null}
                  {row.detail ? <span className="truncate whitespace-pre">{row.code ? ` · ${row.detail}` : row.detail}</span> : null}
                </span>
              ) : null}
            </span>
            <span className="shrink-0 text-end text-sm text-kumo-subtle tabular-nums">{row.aside}</span>
            <CaretRightIcon size={14} className="shrink-0 text-kumo-subtle" aria-hidden />
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** One card, one tab per pile of work, as face attendance's home: the tab that is open is all the card shows (KEHOACH 10.12). */
function Piles({ title, asked }: { title: string; asked: Asked[] }) {
  const t = useTranslations("overview");
  const format = useFormatter();
  const [tab, setTab] = useState<PileKey | null>(null);
  const pending = asked.some((one) => one.query.isPending);
  const failed = asked.filter((one) => one.query.isError);
  const shown = asked.flatMap((one): [PileKey, Pile][] => (one.pile ? [[one.key, one.pile]] : []));
  const current = shown.find(([key]) => key === tab) ?? shown.find(([, pile]) => pile.total > 0) ?? shown[0];
  const alone = asked.length === 1 ? current?.[1] : undefined;
  const heading = alone ? (alone.total > 0 ? `${alone.alone} · ${format.number(alone.total)}` : alone.alone) : title;
  return (
    <HomeCard
      title={heading}
      link={current && current[1].total > current[1].rows.length ? { href: current[1].full, label: t("fullListOf", { count: current[1].total }) } : undefined}
    >
      {failed.length > 0 ? (
        <div className="p-4">
          <Failed onRetry={() => failed.forEach((one) => void one.query.refetch())} />
        </div>
      ) : pending || !current ? (
        <SkeletonRows rows={3} />
      ) : (
        <>
          {alone ? null : (
            <CardTabs
              layout="pairs"
              value={current[0]}
              onChange={setTab}
              tabs={shown.map(([key, pile]) => ({ value: key, label: pile.label, count: format.number(pile.total) }))}
            />
          )}
          <PileList key={current[0]} pile={current[1]} />
        </>
      )}
    </HomeCard>
  );
}

/** What waits on somebody: boards to take in, boards gone quiet, samples to hear, jobs running (KEHOACH 10.12); samples
 *  only where a board records them (KEHOACH 10.6). */
function AttentionCard({ staff, samples }: { staff: boolean; samples: boolean }) {
  const t = useTranslations("overview");
  const devices = useTranslations("devices");
  const jobs = useTranslations("jobs");
  const words = useSampleWords();
  const seen = useSeen();
  const stepName = useStepName();
  const ranFor = useRanFor();
  const now = useNow({ updateInterval: kRereadMs });
  const pendingBoards = useFewDevices("pending", staff);
  const offlineBoards = useFewDevices("offline");
  const review = useQuery({
    queryKey: SAMPLE_KEYS.list("status=REVIEW&home"),
    enabled: staff && samples,
    queryFn: () => api<Page<SampleRow>>(`/samples?status=REVIEW&take=${FEW_DEVICES}`),
    refetchInterval: kRereadMs,
  });
  const running = useQuery({
    queryKey: ["jobs", "list", "status=RUNNING&home"],
    enabled: staff,
    queryFn: () => api<Page<Job>>(`/jobs?status=RUNNING&take=${FEW_DEVICES}`),
    refetchInterval: kRereadMs,
  });

  const boardRow = (row: DeviceRow): PileRow => ({
    key: row.deviceId,
    href: `/devices/${row.deviceId}`,
    name: row.name ?? row.deviceId,
    code: row.name ? row.deviceId : undefined,
    detail: staff ? (row.owner?.name ?? devices("ownerNone")) : undefined,
    aside: seen(row.lastSeenAt),
  });
  const boards = (page: Page<DeviceRow> | undefined, pile: Omit<Pile, "total" | "rows">): Pile | null =>
    page ? { ...pile, total: page.total, rows: page.rows.map(boardRow) } : null;
  const piles: Asked[] = [
    ...(staff
      ? [
          {
            key: "pending" as const,
            query: pendingBoards,
            pile: boards(pendingBoards.data, { label: t("tabPending"), alone: t("waitingTitle"), clear: t("waitingClear"), full: "/devices?show=pending" }),
          },
        ]
      : []),
    {
      key: "offline",
      query: offlineBoards,
      pile: boards(offlineBoards.data, {
        label: t("tabOffline"),
        alone: t("offlineTitle"),
        clear: staff ? t("offlineClear") : t("offlineClearOwn"),
        full: "/devices?show=offline",
      }),
    },
    ...(staff && samples
      ? [
          {
            key: "review" as const,
            query: review,
            pile: review.data
              ? {
                  label: t("tabReview"),
                  alone: t("reviewTitle"),
                  clear: t("reviewClear"),
                  full: "/samples?status=REVIEW",
                  total: review.data.total,
                  rows: review.data.rows.map((row) => ({
                    key: row.id,
                    href: "/samples?status=REVIEW",
                    name: row.phrase?.text ?? "—",
                    detail: words.speaker(row.speaker),
                    aside: seen(row.createdAt),
                  })),
                }
              : null,
          },
        ]
      : []),
    ...(staff
      ? [
          {
            key: "running" as const,
            query: running,
            pile: running.data
              ? {
                  label: t("tabRunning"),
                  alone: t("runningTitle"),
                  clear: t("runningClear"),
                  full: "/jobs?status=RUNNING",
                  total: running.data.total,
                  rows: running.data.rows.map((row) => ({
                    key: row.id,
                    href: `/jobs?job=${row.id}`,
                    name: row.chain ? stepName(row.goal) : row.goal,
                    code: row.chain ? row.goal : undefined,
                    detail: row.chain ? jobs("ofChain", { chain: row.chain.chain, step: row.chain.step + 1, steps: row.chain.steps }) : (row.host ?? undefined),
                    aside: ranFor(row, now.getTime()) ?? "",
                  })),
                }
              : null,
          },
        ]
      : []),
  ];
  return <Piles title={t("attentionTitle")} asked={piles} />;
}

/** How the boards this account sees stand, each number leading to the list filtered to it. */
function FleetCard({ staff }: { staff: boolean }) {
  const t = useTranslations("overview");
  const common = useTranslations("common");
  const counts = useDeviceCounts();
  const held = counts.data;
  const rows = held
    ? [
        { key: "online", label: t("fleetOnline"), value: t("fleetOf", { count: held.online, total: held.online + held.offline }), href: "/devices?show=online", warn: false },
        { key: "offline", label: t("fleetOffline"), value: t("boards", { count: held.offline }), href: "/devices?show=offline", warn: held.offline > 0 },
        ...(staff
          ? [
              { key: "pending", label: t("fleetPending"), value: t("boards", { count: held.pending }), href: "/devices?show=pending", warn: held.pending > 0 },
              { key: "update", label: t("fleetUpdate"), value: t("boards", { count: held.update }), href: "/devices?show=update", warn: false },
            ]
          : []),
      ]
    : [];
  return (
    <HomeCard title={t("fleetTitle")} link={{ href: "/devices", label: common("seeAll") }}>
      {counts.isError ? (
        <div className="p-4">
          <Failed onRetry={() => void counts.refetch()} />
        </div>
      ) : !held ? (
        <SkeletonRows rows={staff ? 4 : 2} />
      ) : (
        <ul className="m-0 flex list-none flex-col p-0">
          {rows.map((row) => (
            <li key={row.key} className="border-b border-kumo-hairline last:border-0">
              <Link href={row.href} className="flex min-h-11 items-center gap-3 px-4 hover:bg-kumo-tint motion-press">
                <span className="min-w-0 flex-1 truncate">{row.label}</span>
                <span className={cn("shrink-0 font-medium tabular-nums", row.warn && "text-kumo-warning")}>{row.value}</span>
                <CaretRightIcon size={14} className="shrink-0 text-kumo-subtle" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </HomeCard>
  );
}

/** The landing of every role, as face attendance's home: one card of what waits, a tab a pile, and the newest pictures in
 *  the main column; the fleet's standing beside it (KEHOACH 10.12). */
export default function OverviewPage() {
  const t = useTranslations("overview");
  const format = useFormatter();
  const now = useNow({ updateInterval: kClockMs });
  const { user } = useSession();
  const staff = user?.role !== "USER";
  const reach = useReach();
  return (
    <>
      <PageHeader title={t("title")} description={format.dateTime(now, { weekday: "long", day: "numeric", month: "long", year: "numeric" })} />
      <PageLayout aside={<FleetCard staff={staff} />}>
        <div className="flex flex-col gap-4">
          <AttentionCard staff={staff} samples={reach?.includes("samples") ?? false} />
          {reach?.includes("camera") ? <LatestCaptureCard camera /> : null}
        </div>
      </PageLayout>
    </>
  );
}
