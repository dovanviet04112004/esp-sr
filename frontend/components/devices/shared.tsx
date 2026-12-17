"use client";

import { useQuery } from "@tanstack/react-query";
import { useFormatter, useNow, useTranslations } from "next-intl";

import type { Column } from "@/components/tables/data-table";
import { StatePill, type Tone } from "@/components/ui/pill";
import { Link } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { cn } from "@/lib/cn";
import { FEATURES, type Feature } from "@/lib/generated/features";
import { PROJECT_KEYS, type BoardUpdateLabel, type DeviceRow } from "@/lib/socket";

// "Last heard" moves on by itself, as a clock on the wall does.
const kNowTickMs = 30_000;
const KIB = 1024;

/** The chips a board can carry, and the label each reads as (KEHOACH 10.5). */
export const CHIPS = ["esp32s3", "esp32s31"] as const;
export const CHIP_NAME: Record<string, string> = { esp32s3: "ESP32-S3", esp32s31: "ESP32-S31" };
const UPDATE_TONE: Record<BoardUpdateLabel, Tone> = { BEHIND: "idle", UPDATING: "waiting", FAILED: "bad" };

// A feature the contract gains fails typecheck here until it has a label (KEHOACH 10.6).
const FEATURE_LABEL = {
  voice: "feature_voice",
  camera: "feature_camera",
  sensors: "feature_sensors",
  speaker: "feature_speaker",
  board_page: "feature_board_page",
  samples: "feature_samples",
  ota: "feature_ota",
  activities: "feature_activities",
} as const satisfies Record<Feature, string>;

/** A product line: its boards' standing, and the defaults a board gets as it is taken in (KEHOACH 10.6). */
export interface Project {
  id: string;
  key: string;
  name: string;
  description: string | null;
  /** Kind and chip of the first board that reported the project; nobody types them. */
  board: string | null;
  chip: string | null;
  commandSet: { id: string; name: string } | null;
  volumePercent: number | null;
  /** Every board of the project, the waiting ones too. */
  boards: number;
  online: number;
  pending: number;
  update: number;
}

/** Every project, for staff: the Dự án tab and the project choice of the board dialogs. */
export function useProjects(enabled = true) {
  return useQuery({ queryKey: PROJECT_KEYS.all, enabled, queryFn: () => api<Project[]>("/projects") });
}

/** What a board can do, one pill a feature in the contract's order. */
export function FeaturePills({ features }: { features: readonly Feature[] }) {
  const t = useTranslations("devices");
  if (features.length === 0) {
    return <span className="text-kumo-subtle">{t("featuresNone")}</span>;
  }
  return (
    <span className="flex flex-wrap justify-end gap-1">
      {FEATURES.filter((key) => features.includes(key)).map((key) => (
        <StatePill key={key}>{t(FEATURE_LABEL[key])}</StatePill>
      ))}
    </span>
  );
}

export function ChipLabel({ chip, board }: { chip: string | null; board: string | null }) {
  const t = useTranslations("devices");
  if (!chip && !board) {
    return <span className="text-kumo-subtle">{t("chipUnknown")}</span>;
  }
  return <span>{[chip ? (CHIP_NAME[chip] ?? chip) : null, board ? t("boardLabel", { board }) : null].filter(Boolean).join(" · ")}</span>;
}

/** A board's update label, as face attendance's kiosk list marks a kiosk behind or installing (KEHOACH 10.10). */
export function UpdatePill({ label, className }: { label: BoardUpdateLabel; className?: string }) {
  const t = useTranslations("devices");
  return (
    <StatePill tone={UPDATE_TONE[label]} className={className}>
      {t(`update_${label}`)}
    </StatePill>
  );
}

export function OnlinePill({ online }: { online: boolean }) {
  const t = useTranslations("devices");
  return <StatePill tone={online ? "good" : "idle"}>{online ? t("online") : t("offline")}</StatePill>;
}

/** Online or not, "waiting" beside it while the registry has not taken the board in, and for staff its update label;
 *  stacked, a phone card holds them one above the other and leaves the update label to the line under the board's id. */
export function StatePills({
  row,
  staff = false,
  stacked = false,
}: {
  row: Pick<DeviceRow, "online" | "status" | "update">;
  staff?: boolean;
  stacked?: boolean;
}) {
  const t = useTranslations("devices");
  return (
    <span className={cn("flex flex-wrap items-center gap-1.5", stacked && "max-md:flex-col max-md:items-end max-md:gap-1")}>
      {row.status === "PENDING" ? <StatePill tone="waiting">{t("statusPENDING")}</StatePill> : null}
      <OnlinePill online={row.online} />
      {staff && row.update ? <UpdatePill label={row.update} className={stacked ? "max-md:hidden" : undefined} /> : null}
    </span>
  );
}

/** When the board was last heard, as "2 minutes ago". */
export function useSeen(): (at: string | null) => string {
  const t = useTranslations("devices");
  const format = useFormatter();
  const now = useNow({ updateInterval: kNowTickMs });
  // The clock ticks every 30 s, so a report newer than it would read as "in 16 seconds".
  return (at) => (at ? format.relativeTime(new Date(Math.min(Date.parse(at), now.getTime())), now) : t("never"));
}

export function kib(bytes: unknown): string {
  return typeof bytes === "number" ? `${Math.round(bytes / KIB)} KiB` : "—";
}

export function numberOf(held: Record<string, unknown> | null, key: string): number | undefined {
  const value = held?.[key];
  return typeof value === "number" ? value : undefined;
}

/** A board names itself by its given name over its id, the id kept under it for whoever types it; a phone card adds the
 *  update label there, as its pill would leave the id no room. */
export function DeviceCell({ row, update = null }: { row: Pick<DeviceRow, "deviceId" | "name">; update?: BoardUpdateLabel | null }) {
  const t = useTranslations("devices");
  return (
    <span className="flex min-w-0 flex-col">
      <span className={row.name ? "truncate font-medium" : "truncate font-mono font-medium"}>{row.name ?? row.deviceId}</span>
      <span className="truncate text-sm text-kumo-subtle">
        <span className={cn(row.name && "font-mono", !row.name && update && "max-md:hidden")}>{row.name ? row.deviceId : t("unnamed")}</span>
        {update ? <span className="md:hidden">{row.name ? ` · ${t(`update_${update}`)}` : t(`update_${update}`)}</span> : null}
      </span>
    </span>
  );
}

/** A few boards as rows that each open their own page, with when each was last heard. */
export function BoardLinks({ rows, className }: { rows: Pick<DeviceRow, "deviceId" | "name" | "lastSeenAt">[]; className?: string }) {
  const seen = useSeen();
  return (
    <ul className={className ?? "-mx-2 -my-1 flex flex-col"}>
      {rows.map((row) => (
        <li key={row.deviceId}>
          <Link href={`/devices/${row.deviceId}`} className="flex min-h-11 items-center justify-between gap-3 rounded-md px-2 py-1.5 hover:bg-kumo-tint">
            <DeviceCell row={row} />
            <span className="shrink-0 text-sm text-kumo-subtle">{seen(row.lastSeenAt)}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function useDeviceColumns(staff: boolean): Column<DeviceRow>[] {
  const t = useTranslations("devices");
  const seen = useSeen();
  const columns: Column<DeviceRow>[] = [
    {
      id: "device",
      header: t("colDevice"),
      priority: 1,
      cell: (row) => <DeviceCell row={row} update={staff ? row.update : null} />,
      card: (row) => row.name ?? row.deviceId,
    },
    { id: "state", header: t("colState"), priority: 1, cell: (row) => <StatePills row={row} staff={staff} stacked /> },
    { id: "seen", header: t("colSeen"), priority: 2, cell: (row) => <span className="whitespace-nowrap">{seen(row.lastSeenAt)}</span> },
    { id: "fw", header: t("colFw"), priority: 3, cell: (row) => <span className="font-mono">{row.fwVersion ?? "—"}</span> },
    {
      id: "signal",
      header: t("colSignal"),
      priority: 3,
      numeric: true,
      cell: (row) => {
        const rssi = numberOf(row.heartbeat, "rssiDbm");
        return rssi === undefined ? "—" : `${rssi} dBm`;
      },
    },
    { id: "memory", header: t("colMemory"), priority: 3, numeric: true, cell: (row) => kib(numberOf(row.heartbeat, "heapInternalMin")) },
  ];
  if (!staff) {
    // A USER sees no technical part of a board (KEHOACH 10.4).
    return columns.filter((one) => one.id === "device" || one.id === "state" || one.id === "seen");
  }
  columns.splice(
    2,
    0,
    {
      id: "owner",
      header: t("colOwner"),
      priority: 3,
      truncate: true,
      cell: (row) => (row.owner ? row.owner.name : <span className="text-kumo-subtle">{t("ownerNone")}</span>),
    },
    // One project is one kind of board, so the kind the board reports rides under its project in one column.
    {
      id: "project",
      header: t("colProject"),
      priority: 2,
      cell: (row) => (
        <span className="flex min-w-0 flex-col">
          <span className={row.project ? "truncate" : "truncate text-kumo-subtle"}>{row.project?.name ?? t("projectNone")}</span>
          <span className="truncate text-sm whitespace-nowrap text-kumo-subtle">
            <ChipLabel chip={row.chip} board={row.board} />
          </span>
        </span>
      ),
    },
  );
  return columns;
}
