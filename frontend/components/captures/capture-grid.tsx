"use client";

import { cn, Empty, LayerCard } from "@cloudflare/kumo";
import { ArrowRightIcon, CheckSquareIcon, ImagesIcon, SquareIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { PagingRow, type Paging } from "@/components/tables/data-table";
import { Failed } from "@/components/ui/failed";
import { StatePill } from "@/components/ui/pill";
import { SkeletonLine } from "@/components/ui/skeleton";
import { Link } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { dayOf, dayOnly, stampOptions, todayIso } from "@/lib/format";
import { CAPTURE_KEYS } from "@/lib/socket";

import { BoxedPicture } from "./box-overlay";
import { CapturePills, classesOf, useClassName, useTakenAt, type CapturePage, type CaptureRow } from "./shared";

const kSkeletonTiles = 8;
const kClassesShown = 3;
const MS_PER_DAY = 86_400_000;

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

/** A plain left click opens the viewer; a modified click keeps the link, so a new tab still opens the full page. */
function plainClick(event: React.MouseEvent): boolean {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

/** One capture as a tile: the picture with its boxes, the time of day (the day heads its group), the board, what it shows.
 *  While choosing, a click marks it instead of opening it. */
function CaptureTile({
  row,
  showBoard,
  onOpen,
  chosen,
  onToggle,
}: {
  row: CaptureRow;
  showBoard: boolean;
  onOpen?: (id: string) => void;
  chosen?: boolean;
  onToggle?: (id: string) => void;
}) {
  const t = useTranslations("captures");
  const format = useFormatter();
  const choosing = onToggle !== undefined;
  const time = row.takenAt ? format.dateTime(new Date(row.takenAt), { hour: "2-digit", minute: "2-digit" }) : t("takenUnknown");
  return (
    <li className="min-w-0">
      <Link
        href={`/captures/${row.id}`}
        aria-pressed={choosing ? chosen : undefined}
        onClick={(event) => {
          if (choosing) {
            event.preventDefault();
            onToggle(row.id);
          } else if (onOpen && plainClick(event)) {
            event.preventDefault();
            onOpen(row.id);
          }
        }}
        className={cn(
          "group relative flex h-full flex-col gap-2 rounded-lg p-1.5 hover:bg-kumo-tint focus-visible:outline-2 focus-visible:outline-kumo-focus",
          chosen && "bg-kumo-tint ring-2 ring-kumo-brand",
        )}
      >
        <BoxedPicture capture={row} labels={false} />
        {choosing ? (
          <span className="absolute top-3 left-3 rounded-md bg-kumo-base/90 p-1 shadow-sm" aria-hidden>
            {chosen ? <CheckSquareIcon size={20} weight="fill" className="text-kumo-brand" /> : <SquareIcon size={20} className="text-kumo-subtle" />}
          </span>
        ) : null}
        <span className="flex min-w-0 flex-col gap-0.5 px-0.5">
          <span className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <span className="font-medium tabular-nums">{time}</span>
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

interface Day {
  key: string;
  rows: CaptureRow[];
}

/** Rows in the api's order cut into the app's calendar days of listedAt, the key the api sorts by. */
function daysOf(rows: CaptureRow[]): Day[] {
  const days: Day[] = [];
  for (const row of rows) {
    const key = dayOf(row.listedAt);
    const last = days.at(-1);
    if (last?.key === key) {
      last.rows.push(row);
    } else {
      days.push({ key, rows: [row] });
    }
  }
  return days;
}

/** A day as people say it: Hôm nay, Hôm qua, else the weekday and the date. */
function useDayName(): (key: string) => string {
  const t = useTranslations("captures");
  const format = useFormatter();
  return (key) => {
    const today = todayIso();
    const yesterday = dayOf(dayOnly(today).getTime() - MS_PER_DAY);
    if (key === today) {
      return t("dayToday");
    }
    if (key === yesterday) {
      return t("dayYesterday");
    }
    return format.dateTime(dayOnly(key), { weekday: "long", day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" });
  };
}

const GRID = "m-0 grid list-none grid-cols-2 gap-1 p-2 @xl:grid-cols-3 @3xl:grid-cols-4 @5xl:grid-cols-5";

/** Every capture of a list page, newest first, one group a day under a heading that stays while it scrolls; the api's
 *  paging under it (KEHOACH 10.12). onOpen shows a capture over the list; chosen and onToggle mark many for a batch. */
export function CaptureGrid({
  rows,
  pending,
  failed,
  onRetry,
  empty,
  emptyHint,
  paging,
  showBoard = true,
  onOpen,
  chosen,
  onToggle,
}: {
  rows: CaptureRow[] | undefined;
  pending: boolean;
  failed: boolean;
  onRetry: () => void;
  empty: string;
  emptyHint?: string;
  paging?: Paging;
  showBoard?: boolean;
  onOpen?: (id: string) => void;
  chosen?: ReadonlySet<string>;
  onToggle?: (id: string) => void;
}) {
  const t = useTranslations("captures");
  const dayName = useDayName();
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
    // Visible overflow, or the card becomes the day headings' scroll box and they stick inside it.
    <LayerCard className="@container overflow-visible p-0">
      {pending ? (
        <ul className={GRID}>
          {Array.from({ length: kSkeletonTiles }, (_, at) => (
            <li key={at} className="flex flex-col gap-2 p-1.5">
              <div className="w-full rounded-lg bg-kumo-tint" style={{ aspectRatio: "3 / 4" }} />
              <SkeletonLine minWidth={40} maxWidth={70} />
              <SkeletonLine minWidth={30} maxWidth={60} />
            </li>
          ))}
        </ul>
      ) : (
        daysOf(rows ?? []).map((day) => (
          <section key={day.key} aria-label={dayName(day.key)} className="group/day">
            <h2 className="sticky top-[calc(58px+env(safe-area-inset-top))] z-10 m-0 flex items-baseline justify-between gap-2 border-b border-kumo-hairline bg-kumo-base/95 px-3.5 py-2 text-sm font-semibold backdrop-blur group-first/day:rounded-t-lg">
              <span className="first-letter:uppercase">{dayName(day.key)}</span>
              <span className="font-normal text-kumo-subtle tabular-nums">{t("dayCount", { count: day.rows.length })}</span>
            </h2>
            <ul className={GRID}>
              {day.rows.map((row) => (
                <CaptureTile
                  key={row.id}
                  row={row}
                  showBoard={showBoard}
                  onOpen={onOpen}
                  chosen={chosen?.has(row.id)}
                  onToggle={onToggle}
                />
              ))}
            </ul>
          </section>
        ))
      )}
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
