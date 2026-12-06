"use client";

import { CaretRightIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useFormatter, useNow, useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { LatestCaptureCard } from "@/components/captures/capture-grid";
import { BoardLinks } from "@/components/devices/shared";
import { useStepName, type Job } from "@/components/jobs/progress";
import { useSampleWords, type SampleRow } from "@/components/samples/shared";
import { Failed } from "@/components/ui/failed";
import { AllClear, HomeCard, PageHeader, PageLayout } from "@/components/ui/page";
import { SkeletonLine } from "@/components/ui/skeleton";
import { Link } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { useSession } from "@/lib/auth";
import { cn } from "@/lib/cn";
import { FEW_DEVICES, SAMPLE_KEYS, useDeviceCounts, useFewDevices, type Page } from "@/lib/socket";

// The date in the header turns over with the day, not with the minute.
const kClockMs = 60_000;
const kRereadMs = 10_000;
const BOARD_ROWS = "flex flex-col px-2 py-1";
const ROW_LINK = "flex min-h-11 items-center gap-3 px-4 py-2 hover:bg-kumo-tint";

function SkeletonRows({ rows }: { rows: number }) {
  return (
    <div className="flex flex-col gap-3 p-4">
      {Array.from({ length: rows }, (_, at) => (
        <SkeletonLine key={at} minWidth={45} maxWidth={85} />
      ))}
    </div>
  );
}

/** Boards of one filter that want somebody's eye, a few of them, with the way to all of them (KEHOACH 10.12). */
function BoardsCard({ show, title, clear }: { show: "pending" | "offline"; title: string; clear: string }) {
  const common = useTranslations("common");
  const few = useFewDevices(show);
  const held = few.data;
  return (
    <HomeCard
      title={held && held.total > 0 ? `${title} · ${held.total}` : title}
      link={held && held.total > FEW_DEVICES ? { href: `/devices?show=${show}`, label: common("seeAll") } : undefined}
    >
      {few.isError ? (
        <div className="p-4">
          <Failed onRetry={() => void few.refetch()} />
        </div>
      ) : !held ? (
        <SkeletonRows rows={2} />
      ) : held.total === 0 ? (
        <AllClear>{clear}</AllClear>
      ) : (
        <BoardLinks rows={held.rows} className={BOARD_ROWS} />
      )}
    </HomeCard>
  );
}

/** A few rows of work waiting somewhere else, the total in the title and the way to the whole list (KEHOACH 10.12). */
function WorkCard<T extends { id: string }>({
  title,
  clear,
  all,
  page,
  failed,
  onRetry,
  line,
}: {
  title: string;
  clear: string;
  all: string;
  page: Page<T> | undefined;
  failed: boolean;
  onRetry: () => void;
  line: (row: T) => { href: string; main: ReactNode; detail: ReactNode };
}) {
  const common = useTranslations("common");
  const total = page?.total ?? 0;
  return (
    <HomeCard title={total > 0 ? `${title} · ${total}` : title} link={total > (page?.rows.length ?? 0) ? { href: all, label: common("seeAll") } : undefined}>
      {failed ? (
        <div className="p-4">
          <Failed onRetry={onRetry} />
        </div>
      ) : !page ? (
        <SkeletonRows rows={2} />
      ) : total === 0 ? (
        <AllClear>{clear}</AllClear>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0">
          {page.rows.map((row) => {
            const shown = line(row);
            return (
              <li key={row.id} className="border-b border-kumo-hairline last:border-0">
                <Link href={shown.href} className={ROW_LINK}>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate font-medium">{shown.main}</span>
                    <span className="truncate text-sm text-kumo-subtle">{shown.detail}</span>
                  </span>
                  <CaretRightIcon size={14} className="shrink-0 text-kumo-subtle" aria-hidden />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </HomeCard>
  );
}

/** Samples the check could not decide, each opening the review queue. */
function ReviewCard() {
  const t = useTranslations("overview");
  const words = useSampleWords();
  const waiting = useQuery({
    queryKey: SAMPLE_KEYS.list("status=REVIEW&home"),
    queryFn: () => api<Page<SampleRow>>(`/samples?status=REVIEW&take=${FEW_DEVICES}`),
    refetchInterval: kRereadMs,
  });
  return (
    <WorkCard
      title={t("reviewTitle")}
      clear={t("reviewClear")}
      all="/samples/review"
      page={waiting.data}
      failed={waiting.isError}
      onRetry={() => void waiting.refetch()}
      line={(row) => ({ href: "/samples/review", main: row.phrase?.text ?? "—", detail: words.speaker(row.speaker) })}
    />
  );
}

/** Jobs a worker runs now, training steps among them, each opening over the job list. */
function RunningCard() {
  const t = useTranslations("overview");
  const jobs = useTranslations("jobs");
  const stepName = useStepName();
  const running = useQuery({
    queryKey: ["jobs", "list", "status=RUNNING&home"],
    queryFn: () => api<Page<Job>>(`/jobs?status=RUNNING&take=${FEW_DEVICES}`),
    refetchInterval: kRereadMs,
  });
  return (
    <WorkCard
      title={t("runningTitle")}
      clear={t("runningClear")}
      all="/jobs?status=RUNNING"
      page={running.data}
      failed={running.isError}
      onRetry={() => void running.refetch()}
      line={(row) => ({
        href: `/jobs?job=${row.id}`,
        main: row.chain ? stepName(row.goal) : row.goal,
        detail: row.chain ? jobs("ofChain", { chain: row.chain.chain, step: row.chain.step + 1, steps: row.chain.steps }) : (row.host ?? "—"),
      })}
    />
  );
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
        <SkeletonRows rows={3} />
      ) : (
        <ul className="m-0 flex list-none flex-col p-0">
          {rows.map((row) => (
            <li key={row.key} className="border-b border-kumo-hairline last:border-0">
              <Link href={row.href} className="flex min-h-11 items-center gap-3 px-4 hover:bg-kumo-tint">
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

/** The landing of every role: what wants an eye, boards, samples to hear, jobs running, the newest pictures, in the main
 *  column; the fleet's standing beside it (KEHOACH 10.12). */
export default function OverviewPage() {
  const t = useTranslations("overview");
  const format = useFormatter();
  const now = useNow({ updateInterval: kClockMs });
  const { user } = useSession();
  const staff = user?.role !== "USER";
  return (
    <>
      <PageHeader title={t("title")} description={format.dateTime(now, { weekday: "long", day: "numeric", month: "long", year: "numeric" })} />
      <PageLayout aside={<FleetCard staff={staff} />}>
        <div className="flex flex-col gap-4">
          {staff ? <BoardsCard show="pending" title={t("waitingTitle")} clear={t("waitingClear")} /> : null}
          <BoardsCard show="offline" title={t("offlineTitle")} clear={t("offlineClear")} />
          {staff ? <ReviewCard /> : null}
          {staff ? <RunningCard /> : null}
          <LatestCaptureCard camera={false} />
        </div>
      </PageLayout>
    </>
  );
}
