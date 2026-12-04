"use client";

import { CaretRightIcon } from "@phosphor-icons/react";
import { useFormatter, useNow, useTranslations } from "next-intl";

import { BoardLinks } from "@/components/devices/shared";
import { Failed } from "@/components/ui/failed";
import { AllClear, HomeCard, PageHeader, PageLayout } from "@/components/ui/page";
import { SkeletonLine } from "@/components/ui/skeleton";
import { Link } from "@/i18n/navigation";
import { useSession } from "@/lib/auth";
import { cn } from "@/lib/cn";
import { FEW_DEVICES, useDeviceCounts, useFewDevices } from "@/lib/socket";

// The date in the header turns over with the day, not with the minute.
const kClockMs = 60_000;
const BOARD_ROWS = "flex flex-col px-2 py-1";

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

/** The landing of every role: the boards that want an eye in the main column, the fleet's standing beside it (KEHOACH 10.12). */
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
        </div>
      </PageLayout>
    </>
  );
}
