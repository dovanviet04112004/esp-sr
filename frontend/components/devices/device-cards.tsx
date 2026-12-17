"use client";

import { Banner, Button, Collapsible, DropdownMenu, Input, LayerCard, LayerDialog, Select, Switch } from "@cloudflare/kumo";
import {
  CameraIcon,
  CaretDownIcon,
  CircuitryIcon,
  ClockIcon,
  DotsThreeIcon,
  HeartbeatIcon,
  ListBulletsIcon,
  PaperPlaneTiltIcon,
  PencilSimpleIcon,
  NotebookIcon,
  PulseIcon,
  RecordIcon,
  StopIcon,
  TrashIcon,
  UsersThreeIcon,
  WarningCircleIcon,
  WaveformIcon,
} from "@phosphor-icons/react";
import { useMutation, useQueries } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";

import { BoardActivities, StartActivities } from "@/components/activities/board-activities";
import { clipsOf, SendSet, SetStatePill } from "@/components/commands/send-set";
import { Journey } from "@/components/devices/journey";
import { Link } from "@/i18n/navigation";

import { shownInline, useNotify } from "@/components/ui/notify";
import { Facts } from "@/components/ui/page";
import { StatePill } from "@/components/ui/pill";
import { SkeletonLine } from "@/components/ui/skeleton";
import { api } from "@/lib/api";
import { cn } from "@/lib/cn";
import { useFault } from "@/lib/fault";
import { stampOptions } from "@/lib/format";
import { HEARTBEAT_INTERVAL_S } from "@/lib/generated/topics";
import { NOTE_MAX_S, OUTBOX_CARD_FREE_MIN_PCT } from "@/lib/generated/vision";
import type { HardwarePayload } from "@/lib/generated/hardware";
import type { DeviceDetail, Page } from "@/lib/socket";

import { CHIP_NAME, numberOf } from "./shared";

const kKiB = 1024;
const kMiBPerGiB = 1024;
const kPercent = 100;
const kMinuteS = 60;
const kHourS = 3600;
const kDayS = 86_400;
const kKmhPerCmS = 0.036;
// GPS fixes come as degrees × 1e7 and the IMU temperature as °C × 10, as contracts/schema/sensors.schema.json says.
const kE7 = 1e7;
const kE1 = 10;
const kMapsSearch = "https://www.google.com/maps/search/?api=1&query=";
const kDecimalBelowDm = 100;
const kCompass = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"] as const;
const kCompassStepDeg = 45;
// The place's motions of KEHOACH 3.20: the rest are STILL and STAND; a speed means something only on a vehicle or carried.
const kMovingStates = new Set(["WALK", "RUN", "RIDE", "MOVE"]);
const kSpeedStates = new Set(["RIDE", "MOVE"]);

type Held = Record<string, unknown> | null;

function objectOf(held: Held, key: string): Held {
  const value = held?.[key];
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function numbersOf(held: Held, key: string): number[] | null {
  const value = held?.[key];
  return Array.isArray(value) && value.every((one) => typeof one === "number") ? (value as number[]) : null;
}

const Folded = createContext(false);

/** The board page's facets as one short list, like iPhone's Settings: each card inside becomes a row with its title and a
 *  one-line summary that opens its body in place (KEHOACH 10.12). */
export function BoardSections({ children }: { children: ReactNode }) {
  return (
    <LayerCard className="overflow-hidden p-0">
      <ul className="m-0 flex list-none flex-col divide-y divide-kumo-hairline p-0">
        <Folded.Provider value>{children}</Folded.Provider>
      </ul>
    </LayerCard>
  );
}

/** A card of one board's page: a title strip that may carry when its numbers were heard and an action, over its body; inside
 *  BoardSections a row with the title and summary that opens the body, the time and the action at its top. A section named
 *  by ?open= on the address starts open and in view: a notice links straight to it (KEHOACH 10.11). */
export function BoardCard({
  title,
  summary,
  at,
  action,
  className,
  section,
  children,
}: {
  title: string;
  summary?: ReactNode;
  at?: string | null;
  action?: ReactNode;
  className?: string;
  section?: string;
  children: ReactNode;
}) {
  const t = useTranslations("devices");
  const format = useFormatter();
  const folded = useContext(Folded);
  const asked = useSearchParams().get("open");
  const [open, setOpen] = useState(section !== undefined && asked === section);
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (section !== undefined && asked === section) {
      setOpen(true);
      row.current?.scrollIntoView({ block: "start", behavior: "smooth" });
    }
  }, [asked, section]);
  const heard = at ? (
    <span className="text-sm font-normal text-kumo-subtle tabular-nums">
      {t("heardAt", { time: format.dateTime(new Date(at), { ...stampOptions(at), second: "2-digit" }) })}
    </span>
  ) : null;
  if (folded) {
    return (
      <li ref={row} className={cn("scroll-mt-20", className)}>
        <Collapsible.Root open={open} onOpenChange={setOpen}>
          <Collapsible.Trigger className="flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-start hover:bg-kumo-tint focus-visible:ring-2 focus-visible:ring-kumo-brand focus-visible:outline-none focus-visible:ring-inset">
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="font-medium">{title}</span>
              {summary ? <span className="truncate text-sm text-kumo-subtle">{summary}</span> : null}
            </span>
            <CaretDownIcon size={16} className={cn("shrink-0 text-kumo-subtle transition-transform", open && "rotate-180")} aria-hidden />
          </Collapsible.Trigger>
          <Collapsible.Panel className="@container/card flex flex-col gap-3 px-4 pt-1 pb-4">
            {heard || action ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                {heard ?? <span />}
                {action}
              </div>
            ) : null}
            {children}
          </Collapsible.Panel>
        </Collapsible.Root>
      </li>
    );
  }
  return (
    <LayerCard className={className}>
      <LayerCard.Secondary className="justify-between">
        <span>{title}</span>
        {action ?? heard}
      </LayerCard.Secondary>
      <LayerCard.Primary className="@container/card flex flex-col gap-3">{children}</LayerCard.Primary>
    </LayerCard>
  );
}

/** A card of the board's page while the board is still being read: its title in place, its rows in skeleton (KEHOACH 10.12). */
export function BoardCardLoading({ title, rows }: { title: string; rows: number }) {
  return (
    <LayerCard>
      <LayerCard.Secondary>{title}</LayerCard.Secondary>
      <LayerCard.Primary className="flex flex-col gap-3.5 py-4">
        {Array.from({ length: rows }, (_, at) => (
          <SkeletonLine key={at} minWidth={35} maxWidth={80} />
        ))}
      </LayerCard.Primary>
    </LayerCard>
  );
}

function TwoColumns({ left, right }: { left: [string, ReactNode][]; right: [string, ReactNode][] }) {
  return (
    <div className="grid gap-y-2 @lg/card:grid-cols-2 @lg/card:gap-x-8 @lg/card:gap-y-0 @max-lg/card:[&>dl:first-child>div:last-child]:border-b">
      <Facts rows={left} />
      <Facts rows={right} />
    </div>
  );
}

function Quiet({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <p className="m-0 flex items-center gap-2 text-pretty text-kumo-subtle">
      {icon}
      {children}
    </p>
  );
}

/** The heartbeat's sd block, null on a board without a card slot (KEHOACH 3.19). */
function useCard(hb: Record<string, unknown> | null) {
  const t = useTranslations("devices");
  const format = useFormatter();
  const sd = hb && typeof hb.sd === "object" && hb.sd !== null ? (hb.sd as Record<string, unknown>) : null;
  if (!sd) {
    return null;
  }
  const mounted = sd.mounted === true;
  const total = numberOf(sd, "totalMib");
  const free = numberOf(sd, "freeMib");
  const failures = numberOf(sd, "writeFailures") ?? 0;
  const low = total !== undefined && free !== undefined && free * kPercent < total * OUTBOX_CARD_FREE_MIN_PCT;
  const gib = (mib: number) => format.number(mib / kMiBPerGiB, { style: "unit", unit: "gigabyte", maximumFractionDigits: 1 });
  const space = free !== undefined && total !== undefined ? t("cardSpace", { free: gib(free), total: gib(total) }) : null;
  return {
    rows: [
      [
        t("card"),
        !mounted ? (
          <StatePill key="c" tone="bad">
            {t("cardNone")}
          </StatePill>
        ) : (
          <span key="c" className="inline-flex flex-wrap items-center justify-end gap-2">
            {space}
            {low ? <StatePill tone="waiting">{t("cardLow")}</StatePill> : null}
          </span>
        ),
      ],
      [t("cardEntries"), mounted ? t("cardEntriesValue", { pending: numberOf(sd, "pending") ?? 0, pruned: numberOf(sd, "pruned") ?? 0 }) : "—"],
      [
        t("cardFailures"),
        failures > 0 ? (
          <StatePill key="f" tone="bad">
            {format.number(failures)}
          </StatePill>
        ) : (
          format.number(failures)
        ),
      ],
    ] as [string, ReactNode][],
    summary: !mounted
      ? t("summaryCardNone")
      : failures > 0
        ? t("summaryCardFailures", { count: failures })
        : low && free !== undefined
          ? t("summaryCardLow", { free: gib(free) })
          : null,
  };
}

// A restart nobody asked for: a crash, a hang the watchdog caught, or the supply sagging.
const BAD_RESETS = new Set(["PANIC", "INT_WDT", "TASK_WDT", "WDT", "BROWNOUT", "PWR_GLITCH", "CPU_LOCKUP"]);

/** What the last heartbeat said: how long it has run, why it last restarted, its heat, load, link, memory, drops. */
export function HealthCard({ device }: { device: DeviceDetail }) {
  const t = useTranslations("devices");
  const common = useTranslations("common");
  const format = useFormatter();
  const hb = device.heartbeat;
  const kib = (key: string) => {
    const bytes = numberOf(hb, key);
    return bytes === undefined ? common("empty") : format.number(bytes / kKiB, { style: "unit", unit: "kilobyte", maximumFractionDigits: 0 });
  };
  const uptime = numberOf(hb, "uptimeS");
  const rssi = numberOf(hb, "rssiDbm");
  const load = numbersOf(hb, "coreLoadPct");
  const temp = numberOf(hb, "chipTempC");
  const card = useCard(hb);
  const reset = typeof hb?.resetReason === "string" ? hb.resetReason : null;
  const ran =
    uptime === undefined
      ? common("empty")
      : uptime >= 2 * kDayS
        ? format.number(uptime / kDayS, { style: "unit", unit: "day", unitDisplay: "long", maximumFractionDigits: 1 })
        : format.number(uptime / kHourS, { style: "unit", unit: "hour", unitDisplay: "long", maximumFractionDigits: 1 });
  const summary = hb
    ? [
        reset !== null && BAD_RESETS.has(reset) ? t("summaryCrashed") : null,
        uptime === undefined ? null : t("summaryRan", { ran }),
        temp === undefined ? null : format.number(temp, { style: "unit", unit: "celsius" }),
        t("summaryHeap", { heap: kib("heapInternalFree") }),
        card?.summary ?? null,
      ]
        .filter(Boolean)
        .join(" · ")
    : t("summaryNoHeartbeat");
  return (
    <BoardCard title={t("healthTitle")} summary={summary} at={device.heartbeatAt} section="health">
      {hb ? (
        <TwoColumns
          left={[
            [t("uptime"), ran],
            [
              t("lastReset"),
              reset === null ? (
                common("empty")
              ) : BAD_RESETS.has(reset) ? (
                <StatePill key="r" tone="bad">
                  {t(`reset_${reset}` as never)}
                </StatePill>
              ) : (
                t(`reset_${reset}` as never)
              ),
            ],
            [t("chipTemp"), temp === undefined ? common("empty") : format.number(temp, { style: "unit", unit: "celsius" })],
            [t("coreLoad"), load ? load.map((one) => `${one}%`).join(" · ") : common("empty")],
            [t("rssi"), rssi === undefined ? common("empty") : t("dbm", { value: rssi })],
            ...(card?.rows ?? []),
          ]}
          right={[
            [t("heapNow"), kib("heapInternalFree")],
            [t("heapMin"), kib("heapInternalMin")],
            [t("psram"), kib("heapPsramFree")],
            [t("psramMin"), kib("heapPsramMin")],
            [t("dropped"), t("droppedValue", { frames: numberOf(hb, "framesDropped") ?? 0, events: numberOf(hb, "eventsDropped") ?? 0 })],
            [t("micReadErrors"), numberOf(hb, "i2sReadErrors") ?? common("empty")],
          ]}
        />
      ) : (
        <Quiet icon={<HeartbeatIcon size={16} className="shrink-0" aria-hidden />}>
          {device.online ? t("noHeartbeat", { seconds: HEARTBEAT_INTERVAL_S }) : t("noHeartbeatOffline")}
        </Quiet>
      )}
    </BoardCard>
  );
}

/** The latest 100 ms sample of what the board hears, live while it streams telemetry. */
export function SoundCard({ device }: { device: DeviceDetail }) {
  const t = useTranslations("devices");
  const common = useTranslations("common");
  const telemetry = device.telemetry;
  const samples = Array.isArray(telemetry?.samples) ? (telemetry.samples as Record<string, unknown>[]) : [];
  const last = samples.at(-1) ?? null;
  const state = typeof telemetry?.state === "string" ? telemetry.state : null;
  const doa = numberOf(last, "doaDeg");
  const level = numberOf(last, "levelDbfs");
  const gain = numberOf(last, "gainDb");
  const summary = last
    ? [state ? t(`state_${state}`) : null, level === undefined ? null : t("dbfs", { value: level })].filter(Boolean).join(" · ")
    : t("summaryNoTelemetry");
  return (
    <BoardCard title={t("soundTitle")} summary={summary} section="sound">
      {last ? (
        <>
          {state ? <StatePill tone={state === "LISTEN" ? "idle" : "good"}>{t(`state_${state}`)}</StatePill> : null}
          <TwoColumns
            left={[
              [t("level"), level === undefined ? common("empty") : t("dbfs", { value: level })],
              [t("voice"), last.vad === true ? t("voiceYes") : t("voiceNo")],
            ]}
            right={[
              [t("doa"), doa === undefined ? common("empty") : t("degrees", { value: doa })],
              [t("gain"), gain === undefined ? common("empty") : t("db", { value: gain })],
            ]}
          />
        </>
      ) : (
        <Quiet icon={<WaveformIcon size={16} className="shrink-0" aria-hidden />}>
          {device.online ? t("noTelemetry") : t("noTelemetryOffline")}
        </Quiet>
      )}
    </BoardCard>
  );
}

/** Board C's sensors as its latest report gave them, in words: no chart and no drawn map (KEHOACH 10.12). */
type PartKind = "mic" | "speaker" | "headset" | "camera" | "sd" | "gps" | "ir" | "imu" | "adc" | "led" | "button" | "i2c";

// A kind of part a board reports gets a name here; one this web does not know yet reads as its key.
const PART_LABEL = {
  mic: "part_mic",
  speaker: "part_speaker",
  headset: "part_headset",
  camera: "part_camera",
  sd: "part_sd",
  gps: "part_gps",
  ir: "part_ir",
  imu: "part_imu",
  adc: "part_adc",
  led: "part_led",
  button: "part_button",
  i2c: "part_i2c",
} as const satisfies Record<PartKind, string>;

function isPartKind(kind: string): kind is PartKind {
  return kind in PART_LABEL;
}

/** The pins of a hardware report gathered by the part that uses them, in the order of its parts list, then the rest. */
function pinsByPart(hardware: HardwarePayload): [string, HardwarePayload["pins"]][] {
  const order = [...hardware.parts.map((part) => part.kind), ...hardware.pins.map((pin) => pin.part)];
  const parts = order.filter((part, at) => order.indexOf(part) === at && hardware.pins.some((pin) => pin.part === part));
  return parts.map((part) => [part, hardware.pins.filter((pin) => pin.part === part)]);
}

/** What the board says it is made of and where each part sits, read from up/hardware for staff; a part whose driver did
 *  not come up at boot reads in red (KEHOACH 10.6). */
export function HardwareCard({ device }: { device: DeviceDetail }) {
  const t = useTranslations("devices");
  const format = useFormatter();
  const hardware = device.hardware;
  const partName = (kind: string) => (isPartKind(kind) ? t(PART_LABEL[kind]) : kind);
  if (!hardware) {
    return (
      <BoardCard title={t("hardwareTitle")} summary={t("hardwareNotYet")} section="hardware">
        <Quiet icon={<CircuitryIcon size={16} className="shrink-0" aria-hidden />}>{t("hardwareNone")}</Quiet>
      </BoardCard>
    );
  }
  const mb = (bytes: number | undefined) =>
    bytes === undefined ? null : format.number(bytes / kKiB / kKiB, { style: "unit", unit: "megabyte", maximumFractionDigits: 1 });
  const flash = mb(hardware.flashBytes);
  const psram = mb(hardware.psramBytes);
  const head = [
    CHIP_NAME[hardware.chip] ?? hardware.chip,
    t("boardLabel", { board: hardware.board }),
    flash ? t("hardwareFlash", { size: flash }) : null,
    psram ? t("hardwarePsram", { size: psram }) : null,
  ].filter((part): part is string => part !== null);
  const down = hardware.parts.filter((part) => !part.up).length;
  const summary = down > 0 ? t("hardwareDown", { count: down }) : t("hardwareSummary", { parts: hardware.parts.length, pins: hardware.pins.length });
  return (
    <BoardCard title={t("hardwareTitle")} summary={summary} at={device.hardwareAt} section="hardware">
      <div className="flex flex-col gap-5">
        <p className="m-0">
          {head.map((part, at) => (
            <span key={part}>
              {at > 0 ? " · " : null}
              <span className="whitespace-nowrap">{part}</span>
            </span>
          ))}
        </p>
        <section className="flex flex-col gap-1" aria-label={t("partsTitle")}>
          <h3 className="m-0 text-base font-semibold">{t("partsTitle")}</h3>
          <ul className="m-0 grid list-none gap-x-8 p-0 @lg/card:grid-cols-2">
            {hardware.parts.map((part) => (
              <li
                key={`${part.kind}-${part.model}`}
                className="flex items-center justify-between gap-3 border-b border-kumo-hairline py-2 last:border-0 @lg/card:border-0"
              >
                <span className="flex min-w-0 flex-col">
                  <span className="truncate">{partName(part.kind)}</span>
                  <span className="truncate text-sm text-kumo-subtle">{part.count > 1 ? t("partModelMany", { model: part.model, count: part.count }) : part.model}</span>
                </span>
                <StatePill tone={part.up ? "good" : "bad"}>{part.up ? t("partUp") : t("partDown")}</StatePill>
              </li>
            ))}
          </ul>
        </section>
        <section className="flex flex-col gap-1" aria-label={t("pinsTitle")}>
          <h3 className="m-0 text-base font-semibold">{t("pinsTitle")}</h3>
          <ul className="m-0 flex list-none flex-col p-0">
            {pinsByPart(hardware).map(([part, pins]) => (
              <li key={part} className="flex flex-col gap-1 border-b border-kumo-hairline py-2 last:border-0 @lg/card:flex-row @lg/card:items-baseline @lg/card:gap-4">
                <span className="shrink-0 @lg/card:w-44">{partName(part)}</span>
                <span className="flex min-w-0 flex-wrap gap-x-4 gap-y-1 text-sm">
                  {pins.map((pin) => (
                    <span key={pin.name} className="whitespace-nowrap">
                      <span className="font-mono">{pin.name}</span> <span className="text-kumo-subtle tabular-nums">{pin.gpio}</span>
                    </span>
                  ))}
                </span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </BoardCard>
  );
}

export function SensorsCard({ device, staff }: { device: DeviceDetail; staff: boolean }) {
  const t = useTranslations("devices");
  const motionText = useMotionText();
  const gps = objectOf(device.sensors, "gps");
  const ir = objectOf(device.sensors, "ir");
  const motion = objectOf(device.sensors, "place")?.motion;
  const moving = typeof motion === "string" ? kMovingStates.has(motion) : gps?.hasFix === true && gps.moving === true;
  const summary = [
    moving ? motionText(device.sensors) : null,
    ir ? (ir.active === true ? t("irActive") : t("irIdle")) : null,
    gps ? t("summarySatellites", { used: numberOf(gps, "satellites") ?? 0 }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <BoardCard title={t("sensorsTitle")} summary={device.sensors ? summary : t("sensorsNotYet")} at={device.sensorsAt} section="sensors">
      <SensorFacts sensors={device.sensors} />
      {device.sensors ? <Journey deviceId={device.deviceId} /> : null}
      {staff ? <NavLog device={device} /> : null}
    </BoardCard>
  );
}

type NavFile = { id: string; boot: number; fileSeq: number; bytes: number; receivedAt: string; link: string };
const kNavLogMinutes = [10, 30, 60, 120] as const;
const kBytesPerMb = 1024 * 1024;

/** The raw positioning log for staff: order it for some minutes, stop it, and fetch the files the board sent (KEHOACH 3.20). */
function NavLog({ device }: { device: DeviceDetail }) {
  const t = useTranslations("devices");
  const notify = useNotify();
  const format = useFormatter();
  const [minutes, setMinutes] = useState<string>(String(kNavLogMinutes[2]));
  const [pages, setPages] = useState<string[]>([""]);
  const files = useQueries({
    queries: pages.map((cursor) => ({
      queryKey: ["devices", device.deviceId, "files", "NAV", cursor],
      queryFn: () =>
        api<Page<NavFile> & { next?: string }>(
          `/devices/${device.deviceId}/files?kind=NAV&take=10${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
        ),
    })),
  });
  const order = useMutation({
    mutationFn: (asked: number) =>
      api<{ sentAt: string }>(`/devices/${device.deviceId}/nav-log`, { method: "POST", json: { minutes: asked } }),
    onSuccess: (_, asked) =>
      asked === 0 ? notify.done(t("navLogStopped"), t("sentHint")) : notify.done(t("navLogStarted"), t("navLogStartedHint", { minutes: asked })),
    onError: notify.failed,
  });
  const rows = files.flatMap((one) => one.data?.rows ?? []);
  const first = files[0];
  const next = files[files.length - 1]?.data?.next;
  return (
    <div className="mt-4 flex flex-col gap-3 border-t border-kumo-line pt-4">
      <div>
        <p className="m-0 font-medium">{t("navLogTitle")}</p>
        <p className="m-0 text-sm text-kumo-subtle">{t("navLogHint")}</p>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <Select
          label={t("navLogMinutes")}
          value={minutes}
          onValueChange={(picked) => setMinutes(String(picked ?? minutes))}
          items={Object.fromEntries(kNavLogMinutes.map((one) => [String(one), t("navLogMinutesValue", { minutes: one })]))}
          className="w-40"
        />
        <Button
          variant="secondary"
          icon={RecordIcon}
          disabled={!device.online || order.isPending}
          loading={order.isPending && order.variables !== 0}
          onClick={() => order.mutate(Number(minutes))}
        >
          {t("navLogStart")}
        </Button>
        <Button variant="ghost" icon={StopIcon} disabled={!device.online || order.isPending} loading={order.isPending && order.variables === 0} onClick={() => order.mutate(0)}>
          {t("navLogStop")}
        </Button>
      </div>
      {first?.isPending ? (
        <SkeletonLine />
      ) : rows.length === 0 ? (
        <p className="m-0 text-sm text-kumo-subtle">{t("navLogFilesNone")}</p>
      ) : (
        <div className="flex flex-col gap-1">
          <p className="m-0 text-sm text-kumo-subtle">{t("navLogFiles", { shown: rows.length, total: first?.data?.total ?? rows.length })}</p>
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {rows.map((one) => (
              <li key={one.id} className="flex flex-wrap items-center justify-between gap-x-3 text-sm">
                <span className="tabular-nums">
                  {t("navLogFile", { boot: one.boot, seq: one.fileSeq })} · {format.dateTime(new Date(one.receivedAt), stampOptions(one.receivedAt))} ·{" "}
                  {format.number(one.bytes / kBytesPerMb, { maximumFractionDigits: 1 })} MB
                </span>
                <a href={one.link} download className="text-kumo-link hover:underline">
                  {t("navLogDownload")}
                </a>
              </li>
            ))}
          </ul>
          {next ? (
            <Button variant="ghost" size="sm" className="self-start" onClick={() => setPages((held) => [...held, next])}>
              {t("navLogMore")}
            </Button>
          ) : null}
        </div>
      )}
    </div>
  );
}

function heldFor(seconds: number, format: ReturnType<typeof useFormatter>): string {
  const unit = (value: number, name: string, digits: number) =>
    format.number(value, { style: "unit", unit: name, unitDisplay: "long", maximumFractionDigits: digits });
  if (seconds < 2 * kMinuteS) {
    return unit(seconds, "second", 0);
  }
  if (seconds < 2 * kHourS) {
    return unit(Math.floor(seconds / kMinuteS), "minute", 0);
  }
  return seconds < 2 * kDayS ? unit(seconds / kHourS, "hour", 1) : unit(seconds / kDayS, "day", 1);
}

/** What the board is doing: the place's motion when the board sends one, else the GPS block's flag (KEHOACH 3.19, 3.20). */
function useMotionText(): (sensors: Held) => string | null {
  const t = useTranslations("devices");
  const format = useFormatter();
  return (sensors) => {
    const gps = objectOf(sensors, "gps");
    const place = objectOf(sensors, "place");
    const speed = numberOf(gps, "speedCmS");
    const kmh = speed === undefined ? null : format.number(speed * kKmhPerCmS, { style: "unit", unit: "kilometer-per-hour", maximumFractionDigits: 1 });
    const motion = place?.motion;
    if (typeof motion === "string") {
      const state = t("motionState", { motion, time: heldFor(numberOf(place, "stillS") ?? 0, format) });
      return kSpeedStates.has(motion) && kmh !== null ? t("motionWithSpeed", { state, speed: kmh }) : state;
    }
    const where = place ?? gps;
    const moving = gps?.moving;
    // Older firmware sends no moving flag: the row shows only when the board says which state it is in (KEHOACH 3.19).
    if (where?.hasFix !== true || typeof moving !== "boolean") {
      return null;
    }
    if (!moving) {
      return t("motionStill", { time: heldFor(numberOf(where, "stillS") ?? 0, format) });
    }
    return kmh === null ? t("motionMoving") : t("motionMovingAt", { speed: kmh });
  };
}

/** One sensors report as two columns of facts, as the board page and a capture's page show it. */
export function SensorFacts({ sensors }: { sensors: Record<string, unknown> | null }) {
  const t = useTranslations("devices");
  const common = useTranslations("common");
  const format = useFormatter();
  const motionText = useMotionText();
  const gps = objectOf(sensors, "gps");
  const place = objectOf(sensors, "place");
  const camera = objectOf(place, "camera");
  const ir = objectOf(sensors, "ir");
  const temp = numberOf(objectOf(sensors, "motion"), "tempCE1");
  const adc = numbersOf(objectOf(sensors, "adc"), "channelsMv");
  // Older firmware sends the GPS block alone (KEHOACH 3.20).
  const where = place ?? gps;
  const lat = numberOf(where, "latE7");
  const lon = numberOf(where, "lonE7");
  const at = where?.hasFix === true && lat !== undefined && lon !== undefined ? { lat: lat / kE7, lon: lon / kE7 } : null;
  const accuracyDm = numberOf(place, "accuracyDm");
  const metres = (dm: number) =>
    format.number(dm / kE1, { style: "unit", unit: "meter", maximumFractionDigits: Math.abs(dm) < kDecimalBelowDm ? 1 : 0 });
  const degrees = (de1: number) => format.number(Math.abs(de1) / kE1, { maximumFractionDigits: 0 });
  const bearing = (de1: number, accDe1: number) =>
    t("bearing", { point: kCompass[Math.round(de1 / kE1 / kCompassStepDeg) % kCompass.length], deg: degrees(de1), acc: degrees(accDe1) });
  const motion = motionText(sensors);
  const steps = numberOf(place, "steps");
  const course = numberOf(place, "courseDe1");
  const courseAcc = numberOf(place, "courseAccDe1");
  const alt = numberOf(place, "altDm");
  const altAcc = numberOf(place, "altAccDm");
  const pitch = numberOf(camera, "pitchDe1");
  const roll = numberOf(camera, "rollDe1");
  const azimuth = numberOf(camera, "azimuthDe1");
  const azimuthAcc = numberOf(camera, "azimuthAccDe1");
  const looks = [
    azimuth !== undefined && azimuthAcc !== undefined ? t("cameraFacing", { bearing: bearing(azimuth, azimuthAcc) }) : null,
    pitch === undefined ? null : t("cameraPitch", { dir: degrees(pitch) === degrees(0) ? "level" : pitch > 0 ? "up" : "down", deg: degrees(pitch) }),
    roll === undefined || degrees(roll) === degrees(0) ? null : t("cameraRoll", { deg: degrees(roll) }),
  ]
    .filter(Boolean)
    .join(" · ");
  const row = (label: string, value: ReactNode | null): [string, ReactNode][] => (value === null ? [] : [[label, value]]);
  return (
    <TwoColumns
      left={[
        [
          t("place"),
          at ? (
            <span key="place" className="flex flex-col">
              <a
                href={kMapsSearch + encodeURIComponent(`${at.lat},${at.lon}`)}
                target="_blank"
                rel="noreferrer"
                className="text-kumo-link tabular-nums hover:underline"
              >
                {`${at.lat.toFixed(6)}, ${at.lon.toFixed(6)}`}
              </a>
              {accuracyDm !== undefined && typeof place?.source === "string" ? (
                <span className="text-sm text-kumo-subtle tabular-nums">{t("placeNote", { accuracy: metres(accuracyDm), source: place.source })}</span>
              ) : null}
            </span>
          ) : where ? (
            t("gpsNone")
          ) : (
            common("empty")
          ),
        ],
        ...row(t("motion"), motion),
        ...row(t("steps"), steps === undefined ? null : t("stepsValue", { steps })),
        ...row(t("course"), course === undefined || courseAcc === undefined ? null : bearing(course, courseAcc)),
        ...row(t("altitude"), alt === undefined || altAcc === undefined ? null : t("altitudeValue", { alt: metres(alt), acc: metres(altAcc) })),
        [
          t("satellites"),
          gps ? t("satellitesValue", { used: numberOf(gps, "satellites") ?? 0, seen: numberOf(gps, "inView") ?? 0 }) : common("empty"),
        ],
        [
          t("antenna"),
          gps?.antennaOpen === true ? (
            <StatePill key="antenna" tone="bad">
              {t("antennaOpen")}
            </StatePill>
          ) : gps ? (
            t("antennaOk")
          ) : (
            common("empty")
          ),
        ],
      ]}
      right={[
        ...row(t("camera"), looks === "" ? null : looks),
        [t("ir"), ir ? (ir.active === true ? t("irActive") : t("irIdle")) : common("empty")],
        [t("irHits"), numberOf(ir, "hits") ?? common("empty")],
        [
          t("imuTemp"),
          temp === undefined ? common("empty") : format.number(temp / kE1, { style: "unit", unit: "celsius", maximumFractionDigits: 1 }),
        ],
        [t("adc"), adc ? adc.join(" · ") : common("empty")],
      ]}
    />
  );
}

// The board's refusal codes (host/commands.py); one it may add later reads as itself.
const REFUSALS = new Set(["COMMANDS_INVALID", "COMMANDS_REFUSED", "COMMANDS_NOT_SAVED", "ACTIVITIES_INVALID", "ACTIVITIES_REFUSED", "ACTIVITIES_NOT_SAVED"]);

/** What the board listens by, and where it stands with the set it was last sent; staff change it here (KEHOACH 10.17). */
export function CommandsCard({ device, staff }: { device: DeviceDetail; staff: boolean }) {
  const t = useTranslations("devices");
  const c = useTranslations("commands");
  const [sending, setSending] = useState(false);
  const [code, line] = device.commandsRefusal?.split(":") ?? [];
  // A board that hears through a headset alone hears nothing without one (KEHOACH 10.6).
  const deaf = device.online && device.heartbeat?.headsetLinked === false;
  const standing = device.commandSet ? [device.commandSet.name, c(`setState_${device.setState}`)].join(" · ") : t("noCommandSet");
  const summary = deaf ? t("headsetAway") : standing;
  return (
    <BoardCard title={t("commandsTitle")} summary={summary} at={device.commandsSentAt} section="commands">
      {deaf ? <Banner variant="alert" className="mb-3" icon={<WarningCircleIcon weight="fill" />} title={t("headsetAway")} description={t("headsetAwayHint")} /> : null}
      {device.commandSet ? (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {staff ? (
              <Link href={`/command-sets/${device.commandSet.id}`} className="font-medium text-kumo-link hover:underline">
                {device.commandSet.name}
              </Link>
            ) : (
              <span className="font-medium">{device.commandSet.name}</span>
            )}
            <SetStatePill state={device.setState} online={device.online} clips={clipsOf(device)} />
          </div>
          {code ? (
            <p className="m-0 text-pretty text-kumo-danger">
              {REFUSALS.has(code) ? c(`refusal_${code}` as "refusal_COMMANDS_INVALID") : code}
              {line ? ` · ${c("refusedLine", { id: line })}` : null}
            </p>
          ) : null}
          {device.commandSet.kind === "ACTIVITIES" ? <BoardActivities device={device} /> : null}
        </div>
      ) : (
        <Quiet icon={<ListBulletsIcon size={16} className="shrink-0" aria-hidden />}>{t("noCommandSet")}</Quiet>
      )}
      {staff ? (
        <>
          <Button variant="secondary" size="sm" icon={PaperPlaneTiltIcon} className="self-start" onClick={() => setSending(true)}>
            {device.commandSet ? t("changeSet") : t("pickSet")}
          </Button>
          {sending ? <SendSet deviceIds={[device.deviceId]} current={device.commandSet?.id} onClose={() => setSending(false)} /> : null}
        </>
      ) : null}
    </BoardCard>
  );
}

/** The board's latest events, newest first, each on one line with the time it reached the api. */
export function EventsCard({ device }: { device: DeviceDetail }) {
  const t = useTranslations("devices");
  const format = useFormatter();
  const kinds = new Set(["WAKE", "COMMAND", "REJECT", "ERROR", "CAPTURE"]);
  const codeText = (code: string) => (t.has(`boardCode_${code}` as never) ? t(`boardCode_${code}` as never) : t("eventCode", { code }));
  const newest = device.events[0];
  const summary = newest
    ? `${format.dateTime(new Date(newest.receivedAt), stampOptions(new Date(newest.receivedAt)))} · ${kinds.has(newest.kind) ? t(`event_${newest.kind}`) : newest.kind}`
    : t("noEvents");
  return (
    <BoardCard title={t("eventsTitle")} summary={summary} section="events">
      {device.events.length === 0 ? (
        <Quiet icon={<PulseIcon size={16} className="shrink-0" aria-hidden />}>
          {device.status === "PENDING" ? t("noEventsPending") : t("noEvents")}
        </Quiet>
      ) : (
        <ul className="-my-1 m-0 flex list-none flex-col p-0">
          {device.events.map((event) => {
            const at = new Date(event.receivedAt);
            const score = numberOf(event.payload, "scorePermille");
            const what = [
              typeof event.payload.commandId === "string" ? event.payload.commandId : null,
              typeof event.payload.speakerId === "string" ? t("eventSpeaker", { id: event.payload.speakerId }) : null,
              typeof event.payload.code === "string" || typeof event.payload.code === "number" ? codeText(String(event.payload.code)) : null,
              score === undefined ? null : t("eventScore", { score }),
            ].filter(Boolean);
            return (
              <li key={event.id} className="flex items-baseline gap-3 border-b border-kumo-hairline py-2 last:border-0">
                <span className="min-w-11 shrink-0 text-sm whitespace-nowrap text-kumo-subtle tabular-nums">
                  {format.dateTime(at, stampOptions(at))}
                </span>
                <span className="shrink-0 font-medium">{kinds.has(event.kind) ? t(`event_${event.kind}`) : event.kind}</span>
                <span className="min-w-0 flex-1 truncate text-kumo-subtle">{what.join(" · ")}</span>
              </li>
            );
          })}
        </ul>
      )}
    </BoardCard>
  );
}

type Order = { path: "capture"; mode: "PHOTO" | "JOURNAL" } | { path: "time" };

/** Orders the board takes at once, a button each: a picture or a journal entry on a board with a camera, the clock for staff
 *  (KEHOACH 10.6, 10.12). */
export function QuickOrders({ device, staff }: { device: DeviceDetail; staff: boolean }) {
  const t = useTranslations("devices");
  const notify = useNotify();
  const camera = device.features.includes("camera");
  // A board that guides work is told which to begin; a journal entry of no kind is what its "việc khác" is for.
  const works = device.commandSet?.kind === "ACTIVITIES" && device.features.includes("activities");
  // A capture answers once the board has: taken, or not yet; a busy board or a failed camera comes back as an error.
  const give = useMutation({
    mutationFn: (order: Order) =>
      api<{ sentAt: string; state?: "TAKEN" | "WAITING" }>(`/devices/${device.deviceId}/${order.path}`, {
        method: "POST",
        json: order.path === "capture" ? { mode: order.mode } : undefined,
      }),
    onSuccess: (sent, order) => {
      if (order.path === "time") {
        notify.done(t("sentTime"), t("sentHint"));
      } else if (sent.state === "WAITING") {
        notify.done(t("captureWaiting"), t("sentHint"));
      } else {
        notify.done(t(`taken_${order.mode}`), t(`takenHint_${order.mode}`, { maxS: NOTE_MAX_S }));
      }
    },
    onError: notify.failed,
  });
  if (!camera && !staff) {
    return null;
  }
  const busy = (order: Order) => give.isPending && JSON.stringify(give.variables) === JSON.stringify(order);
  const button = (order: Order, icon: typeof CameraIcon, label: string) => (
    <Button
      variant="secondary"
      icon={icon}
      className="w-full min-w-0 justify-start"
      disabled={!device.online || give.isPending}
      loading={busy(order)}
      onClick={() => give.mutate(order)}
    >
      <span className="truncate">{label}</span>
    </Button>
  );
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-2">
        {works ? <StartActivities device={device} /> : null}
        {camera ? button({ path: "capture", mode: "PHOTO" }, CameraIcon, t(works ? "quickLoosePhoto" : "quickPhoto")) : null}
        {camera && !works ? button({ path: "capture", mode: "JOURNAL" }, NotebookIcon, t("quickJournal")) : null}
        {staff ? button({ path: "time" }, ClockIcon, t("quickTime")) : null}
      </div>
      {device.online ? null : <p className="m-0 text-sm text-kumo-subtle">{t("quickOffline")}</p>}
    </div>
  );
}

interface Person {
  id: string;
  name: string;
  enrolled: boolean;
}

interface Roster {
  version: number;
  check: boolean;
  speakers: Person[];
  enrollingId?: string;
  enrolCount?: number;
}

function rosterOf(held: Record<string, unknown> | null): Roster | null {
  return held && typeof held.version === "number" && typeof held.check === "boolean" && Array.isArray(held.speakers) ? (held as unknown as Roster) : null;
}

type Kept = { id: string; name: string }[];

/** The people a board checks a command's voice against, and whether it checks (KEHOACH 3.17, 10.6); on a board with an
 *  owner they are the board's people, added in the Settings of the board's own page (KEHOACH 10.7). */
export function SpeakersCard({ device }: { device: DeviceDetail }) {
  const t = useTranslations("devices");
  const notify = useNotify();
  const roster = rosterOf(device.roster);
  const owned = device.owner !== null;
  const [sent, setSent] = useState(0);
  const [renaming, setRenaming] = useState<Person | null>(null);
  const [removing, setRemoving] = useState<Person | null>(null);
  const kept = (people: Person[]): Kept => people.map(({ id, name }) => ({ id, name }));
  const send = useMutation({
    mutationFn: (list: { check: boolean; speakers: Kept }) =>
      api<{ version: number }>(`/devices/${device.deviceId}/speakers`, { method: "PUT", json: list }),
    onSuccess: (done) => {
      setSent(done.version);
      notify.done(t("speakersSent"), t("speakersSentHint"));
    },
    onError: notify.failed,
  });
  if (!roster) {
    return (
      <BoardCard title={t("speakersTitle")} summary={t("speakersNone")} section="speakers">
        <Quiet icon={<UsersThreeIcon size={16} className="shrink-0" aria-hidden />}>{t("speakersNone")}</Quiet>
      </BoardCard>
    );
  }
  const waiting = sent > roster.version;
  // Checking with nobody's voiceprint refuses every command (SPEAKER_UNENROLLED), so it is not offered.
  const nobody = !roster.enrollingId && !roster.speakers.some((person) => person.enrolled);
  const unusable = !roster.check && nobody;
  // A new speaker model or roster format drops every voiceprint and leaves the check on (KEHOACH 3.17).
  const refusing = roster.check && nobody;
  const standing = [roster.check ? t("summaryCheckOn") : t("summaryCheckOff"), t("summaryPeople", { count: roster.speakers.length })].join(" · ");
  const summary = refusing ? t("speakersRefusing") : standing;
  return (
    <BoardCard title={t("speakersTitle")} summary={summary} at={device.rosterAt} section="speakers">
      {refusing ? <Banner variant="alert" className="mb-3" icon={<WarningCircleIcon weight="fill" />} title={t("speakersRefusing")} description={t("speakersRefusingHint")} /> : null}
      <div className="flex flex-col gap-1">
        <Switch
          label={t("speakersCheck")}
          checked={roster.check}
          disabled={send.isPending || waiting || unusable}
          onCheckedChange={(check) => send.mutate({ check, speakers: kept(roster.speakers) })}
        />
        <p className="m-0 text-sm text-kumo-subtle">{unusable ? t("speakersCheckNobody") : t("speakersCheckHint")}</p>
      </div>
      {roster.speakers.length === 0 ? (
        <p className="m-0 text-kumo-subtle">{owned ? t("speakersEmptyOwned") : t("speakersEmpty")}</p>
      ) : (
        <ul className="-my-1 m-0 flex list-none flex-col p-0">
          {roster.speakers.map((person) => (
            <li key={person.id} className="flex items-center gap-3 border-b border-kumo-hairline py-1.5 last:border-0">
              <span className="min-w-0 flex-1 truncate">
                <span className="font-medium">{person.name}</span>
                <span className="ms-2 font-mono text-sm text-kumo-subtle">{person.id}</span>
              </span>
              {roster.enrollingId === person.id ? (
                <StatePill tone="waiting">{t("speakerEnrolling", { count: roster.enrolCount ?? 0 })}</StatePill>
              ) : (
                <StatePill tone={person.enrolled ? "good" : "idle"}>{person.enrolled ? t("speakerEnrolled") : t("speakerNotEnrolled")}</StatePill>
              )}
              <DropdownMenu>
                <DropdownMenu.Trigger
                  render={<Button variant="ghost" size="sm" shape="square" icon={DotsThreeIcon} aria-label={t("speakerActions", { name: person.name })} disabled={waiting} />}
                />
                <DropdownMenu.Content align="end">
                  <DropdownMenu.Item icon={PencilSimpleIcon} onClick={() => setRenaming(person)}>
                    {t("speakerRename")}
                  </DropdownMenu.Item>
                  <DropdownMenu.Item icon={TrashIcon} variant="danger" onClick={() => setRemoving(person)}>
                    {t("speakerRemove")}
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu>
            </li>
          ))}
        </ul>
      )}
      {owned && roster.speakers.length > 0 ? <p className="m-0 text-sm text-kumo-subtle">{t("speakersOwnedHint")}</p> : null}
      {waiting ? <p className="m-0 text-sm text-kumo-subtle">{t("speakersWaiting")}</p> : null}
      {renaming ? (
        <RenameSpeaker
          person={renaming}
          onClose={() => setRenaming(null)}
          onSend={(name) => send.mutateAsync({ check: roster.check, speakers: kept(roster.speakers.map((one) => (one.id === renaming.id ? { ...one, name } : one))) })}
        />
      ) : null}
      <RemoveSpeaker
        person={removing}
        owned={owned}
        onClose={() => setRemoving(null)}
        onSend={(person) => send.mutateAsync({ check: roster.check, speakers: kept(roster.speakers.filter((one) => one.id !== person.id)) })}
      />
    </BoardCard>
  );
}

function RenameSpeaker({ person, onClose, onSend }: { person: Person; onClose: () => void; onSend: (name: string) => Promise<unknown> }) {
  const t = useTranslations("devices");
  const common = useTranslations("common");
  const faultOf = useFault();
  const [name, setName] = useState(person.name);
  const save = useMutation({ mutationFn: () => onSend(name.trim()), onSuccess: onClose, onError: shownInline });
  return (
    <LayerDialog.Root open onOpenChange={(open) => !open && onClose()} dismissDisabled={save.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("speakerRenameTitle")}</LayerDialog.Title>
        <LayerDialog.Description>{person.id}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            <Input label={t("speakerName")} maxLength={31} className="w-full" value={name} onChange={(event) => setName(event.target.value)} />
            {save.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(save.error)} /> : null}
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary loading={save.isPending} disabled={!name.trim() || name.trim() === person.name} onClick={() => save.mutate()}>
            {t("speakerRenameSubmit")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}

function RemoveSpeaker({
  person,
  owned,
  onClose,
  onSend,
}: {
  person: Person | null;
  owned: boolean;
  onClose: () => void;
  onSend: (person: Person) => Promise<unknown>;
}) {
  const t = useTranslations("devices");
  const common = useTranslations("common");
  const faultOf = useFault();
  const remove = useMutation({ mutationFn: (one: Person) => onSend(one), onSuccess: onClose, onError: shownInline });
  return (
    <LayerDialog.Alert
      open={person !== null}
      onOpenChange={(open) => {
        if (!open) {
          remove.reset();
          onClose();
        }
      }}
      dismissDisabled={remove.isPending}
    >
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("speakerRemoveTitle", { name: person?.name ?? "" })}</LayerDialog.Title>
        <LayerDialog.Description>{owned ? t("speakerRemoveWarnOwned") : t("speakerRemoveWarn")}</LayerDialog.Description>
        <LayerDialog.Body>
          {remove.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(remove.error)} /> : <span />}
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary variant="destructive" loading={remove.isPending} onClick={() => person && remove.mutate(person)}>
            {t("speakerRemove")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Alert>
  );
}
