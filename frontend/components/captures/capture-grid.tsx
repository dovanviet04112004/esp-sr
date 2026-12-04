"use client";

import { Empty, LayerCard } from "@cloudflare/kumo";
import { ArrowRightIcon, ImagesIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { PagingRow, type Paging } from "@/components/tables/data-table";
import { Failed } from "@/components/ui/failed";
import { StatePill } from "@/components/ui/pill";
import { SkeletonLine } from "@/components/ui/skeleton";
import { Link } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { stampOptions } from "@/lib/format";
import { CAPTURE_KEYS } from "@/lib/socket";

import { BoxedPicture } from "./box-overlay";
import { CapturePills, classesOf, useClassName, useTakenAt, type CapturePage, type CaptureRow } from "./shared";

const kSkeletonTiles = 8;
const kClassesShown = 3;

/** The classes of a capture as one line: the first few in the reader's language, then how many more. */
export function ClassLine({ row }: { row: Pick<CaptureRow, "boxes" | "width"> }) {
  const t = useTranslations("captures");
  const nameOf = useClassName();
  const classes = classesOf(row.boxes);
  if (row.width === null) {
    return <span className="truncate text-kumo-subtle">{t("detectNotRun")}</span>;
  }
  if (classes.length === 0) {
    return <span className="truncate text-kumo-subtle">{t("foundNothing")}</span>;
  }
  const shown = classes.slice(0, kClassesShown).map(nameOf).join(", ");
  const more = classes.length - kClassesShown;
  return <span className="truncate">{more > 0 ? t("classesMore", { shown, more }) : shown}</span>;
}

/** One capture as a tile of the grid: the picture with its boxes, when and by which board it is taken, what it shows. */
function CaptureTile({ row, showBoard }: { row: CaptureRow; showBoard: boolean }) {
  const takenAt = useTakenAt();
  return (
    <li className="min-w-0">
      <Link
        href={`/captures/${row.id}`}
        className="group flex h-full flex-col gap-2 rounded-lg p-1.5 hover:bg-kumo-tint focus-visible:outline-2 focus-visible:outline-kumo-focus"
      >
        <BoxedPicture capture={row} labels={false} />
        <span className="flex min-w-0 flex-col gap-0.5 px-0.5">
          <span className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <span className="font-medium tabular-nums">{takenAt(row)}</span>
            <CapturePills row={row} />
          </span>
          {showBoard ? <span className="truncate text-sm text-kumo-subtle">{row.device.name ?? row.device.deviceId}</span> : null}
          <span className="flex min-w-0 text-sm">
            <ClassLine row={row} />
          </span>
        </span>
      </Link>
    </li>
  );
}

/** A grid of captures for a list page: newest first, a tile each, the api's paging under it (KEHOACH 10.12). */
export function CaptureGrid({
  rows,
  pending,
  failed,
  onRetry,
  empty,
  emptyHint,
  paging,
  showBoard = true,
}: {
  rows: CaptureRow[] | undefined;
  pending: boolean;
  failed: boolean;
  onRetry: () => void;
  empty: string;
  emptyHint?: string;
  paging?: Paging;
  showBoard?: boolean;
}) {
  if (failed) {
    return <Failed onRetry={onRetry} />;
  }
  if (!pending && (rows?.length ?? 0) === 0) {
    return (
      <LayerCard className="p-0">
        <Empty icon={<ImagesIcon size={40} className="text-kumo-inactive" />} title={empty} description={emptyHint} className="py-12" />
      </LayerCard>
    );
  }
  return (
    <LayerCard className="@container p-0">
      <ul className="m-0 grid list-none grid-cols-2 gap-1 p-2 @xl:grid-cols-3 @3xl:grid-cols-4 @5xl:grid-cols-5">
        {pending
          ? Array.from({ length: kSkeletonTiles }, (_, at) => (
              <li key={at} className="flex flex-col gap-2 p-1.5">
                <div className="w-full rounded-lg bg-kumo-tint" style={{ aspectRatio: "3 / 4" }} />
                <SkeletonLine minWidth={40} maxWidth={70} />
                <SkeletonLine minWidth={30} maxWidth={60} />
              </li>
            ))
          : rows?.map((row) => <CaptureTile key={row.id} row={row} showBoard={showBoard} />)}
      </ul>
      {paging && !pending ? <PagingRow paging={paging} /> : null}
    </LayerCard>
  );
}

/** The board page's Ảnh mới nhất: its newest capture with the boxes on it, shown once the board has sent one (KEHOACH 10.12). */
export function LatestCaptureCard({ deviceId, camera }: { deviceId: string; camera: boolean }) {
  const t = useTranslations("captures");
  const format = useFormatter();
  const takenAt = useTakenAt();
  const latest = useQuery({
    queryKey: CAPTURE_KEYS.list(`latest:${deviceId}`),
    queryFn: () => api<CapturePage>(`/captures?deviceId=${encodeURIComponent(deviceId)}&take=1`),
  });
  const row = latest.data?.rows[0];
  if (!row) {
    return camera && latest.isPending ? (
      <Card title={t("latestTitle")}>
        <div className="flex flex-col gap-3 py-1">
          <SkeletonLine minWidth={40} maxWidth={80} />
          <SkeletonLine minWidth={30} maxWidth={60} />
        </div>
      </Card>
    ) : null;
  }
  return (
    <Card
      title={t("latestTitle")}
      at={
        row.takenAt
          ? t("takenAtShort", { time: format.dateTime(new Date(row.takenAt), { ...stampOptions(row.takenAt), second: "2-digit" }) })
          : takenAt(row)
      }
    >
      <div className="grid gap-4 @lg/card:grid-cols-[minmax(0,240px)_minmax(0,1fr)]">
        <Link href={`/captures/${row.id}`} className="block max-w-60 rounded-lg focus-visible:outline-2 focus-visible:outline-kumo-focus">
          <BoxedPicture capture={row} labels={false} />
        </Link>
        <div className="flex min-w-0 flex-col gap-3">
          <span className="flex flex-wrap items-center gap-2">
            <StatePill tone="idle">{t(`mode${row.mode}`)}</StatePill>
            <CapturePills row={row} />
          </span>
          <span className="flex min-w-0">
            <ClassLine row={row} />
          </span>
          <div className="flex flex-col gap-1.5">
            <Link href={`/captures/${row.id}`} className="inline-flex items-center gap-1.5 text-kumo-link hover:underline">
              {t("openCapture")}
              <ArrowRightIcon size={14} aria-hidden />
            </Link>
            <Link href={`/captures?deviceId=${encodeURIComponent(deviceId)}`} className="inline-flex items-center gap-1.5 text-kumo-link hover:underline">
              {t("allOfBoard", { count: latest.data?.total ?? 0 })}
              <ArrowRightIcon size={14} aria-hidden />
            </Link>
          </div>
        </div>
      </div>
    </Card>
  );
}

function Card({ title, at, children }: { title: string; at?: string; children: ReactNode }) {
  return (
    <LayerCard>
      <LayerCard.Secondary className="justify-between">
        <span>{title}</span>
        {at ? <span className="text-sm font-normal text-kumo-subtle tabular-nums">{at}</span> : null}
      </LayerCard.Secondary>
      <LayerCard.Primary className="@container/card flex flex-col gap-3">{children}</LayerCard.Primary>
    </LayerCard>
  );
}
