"use client";

import { Button, LayerCard } from "@cloudflare/kumo";
import {
  CameraIcon,
  ClockIcon,
  HeartbeatIcon,
  ListBulletsIcon,
  PaperPlaneTiltIcon,
  PulseIcon,
  ScanIcon,
  WaveformIcon,
} from "@phosphor-icons/react";
import { useMutation } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";

import { SendSet } from "@/components/commands/send-set";
import { Link } from "@/i18n/navigation";

import { useNotify } from "@/components/ui/notify";
import { AsideCard, Facts } from "@/components/ui/page";
import { StatePill } from "@/components/ui/pill";
import { SkeletonLine } from "@/components/ui/skeleton";
import { api } from "@/lib/api";
import { stampOptions } from "@/lib/format";
import { HEARTBEAT_INTERVAL_S } from "@/lib/generated/topics";
import type { DeviceDetail } from "@/lib/socket";

import { numberOf } from "./shared";

const kKiB = 1024;
const kHourS = 3600;
const kDayS = 86_400;
// GPS fixes come as degrees × 1e7 and the IMU temperature as °C × 10, as contracts/schema/sensors.schema.json says.
const kE7 = 1e7;
const kE1 = 10;
const kOsmZoom = 17;
// The kind of board that carries a camera (KEHOACH 2.1); others drop a capture order without a word.
const kCameraBoard = "C";

type Held = Record<string, unknown> | null;

function objectOf(held: Held, key: string): Held {
  const value = held?.[key];
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function numbersOf(held: Held, key: string): number[] | null {
  const value = held?.[key];
  return Array.isArray(value) && value.every((one) => typeof one === "number") ? (value as number[]) : null;
}

/** A card of one board's page: a title strip that may carry when its numbers were heard, over two columns of facts. */
function BoardCard({ title, at, children }: { title: string; at?: string | null; children: ReactNode }) {
  const t = useTranslations("devices");
  const format = useFormatter();
  return (
    <LayerCard>
      <LayerCard.Secondary className="justify-between">
        <span>{title}</span>
        {at ? (
          <span className="text-sm font-normal text-kumo-subtle tabular-nums">
            {t("heardAt", { time: format.dateTime(new Date(at), { ...stampOptions(at), second: "2-digit" }) })}
          </span>
        ) : null}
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

/** What the last heartbeat said: how long it has run, its link, memory and what it had to drop. */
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
  const ran =
    uptime === undefined
      ? common("empty")
      : uptime >= 2 * kDayS
        ? format.number(uptime / kDayS, { style: "unit", unit: "day", unitDisplay: "long", maximumFractionDigits: 1 })
        : format.number(uptime / kHourS, { style: "unit", unit: "hour", unitDisplay: "long", maximumFractionDigits: 1 });
  return (
    <BoardCard title={t("healthTitle")} at={device.heartbeatAt}>
      {hb ? (
        <TwoColumns
          left={[
            [t("uptime"), ran],
            [t("rssi"), rssi === undefined ? common("empty") : t("dbm", { value: rssi })],
            [t("coreLoad"), load ? load.map((one) => `${one}%`).join(" · ") : common("empty")],
            [t("dropped"), t("droppedValue", { frames: numberOf(hb, "framesDropped") ?? 0, events: numberOf(hb, "eventsDropped") ?? 0 })],
          ]}
          right={[
            [t("heapNow"), kib("heapInternalFree")],
            [t("heapMin"), kib("heapInternalMin")],
            [t("psram"), kib("heapPsramFree")],
            [t("psramMin"), kib("heapPsramMin")],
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
  return (
    <BoardCard title={t("soundTitle")}>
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

/** Board C's sensors as last reported: GPS, infrared, IMU temperature, ADC channels. */
export function SensorsCard({ device }: { device: DeviceDetail }) {
  const t = useTranslations("devices");
  const common = useTranslations("common");
  const format = useFormatter();
  const sensors = device.sensors;
  const gps = objectOf(sensors, "gps");
  const ir = objectOf(sensors, "ir");
  const temp = numberOf(objectOf(sensors, "motion"), "tempCE1");
  const adc = numbersOf(objectOf(sensors, "adc"), "channelsMv");
  const lat = numberOf(gps, "latE7");
  const lon = numberOf(gps, "lonE7");
  const fix = gps?.hasFix === true && lat !== undefined && lon !== undefined;
  const place = fix ? `${(lat / kE7).toFixed(6)}, ${(lon / kE7).toFixed(6)}` : null;
  return (
    <BoardCard title={t("sensorsTitle")} at={device.sensorsAt}>
      <TwoColumns
        left={[
          [
            t("gps"),
            place ? (
              <a
                key="gps"
                href={`https://www.openstreetmap.org/?mlat=${lat! / kE7}&mlon=${lon! / kE7}#map=${kOsmZoom}/${lat! / kE7}/${lon! / kE7}`}
                target="_blank"
                rel="noreferrer"
                className="text-kumo-link hover:underline"
              >
                {place}
              </a>
            ) : gps ? (
              t("gpsNone")
            ) : (
              common("empty")
            ),
          ],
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
          [t("ir"), ir ? (ir.active === true ? t("irActive") : t("irIdle")) : common("empty")],
          [t("irHits"), numberOf(ir, "hits") ?? common("empty")],
          [
            t("imuTemp"),
            temp === undefined ? common("empty") : format.number(temp / kE1, { style: "unit", unit: "celsius", maximumFractionDigits: 1 }),
          ],
          [t("adc"), adc ? adc.join(" · ") : common("empty")],
        ]}
      />
    </BoardCard>
  );
}

// The board's refusal codes (host/commands.py); one it may add later reads as itself.
const REFUSALS = new Set(["COMMANDS_INVALID", "COMMANDS_REFUSED", "COMMANDS_NOT_SAVED"]);

/** The command set the board was sent, whether its latest edit reached it, and what the board said about it (KEHOACH 10.6). */
export function CommandsCard({ device, staff }: { device: DeviceDetail; staff: boolean }) {
  const t = useTranslations("devices");
  const c = useTranslations("commands");
  const [sending, setSending] = useState(false);
  const [code, line] = device.commandsRefusal?.split(":") ?? [];
  return (
    <BoardCard title={t("commandsTitle")} at={device.commandsSentAt}>
      {device.commandSet ? (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Link href={`/command-sets/${device.commandSet.id}`} className="font-medium text-kumo-link hover:underline">
              {device.commandSet.name}
            </Link>
            {code ? <StatePill tone="bad">{c("refused")}</StatePill> : device.commandsBehind ? <StatePill tone="waiting">{c("behind")}</StatePill> : null}
          </div>
          {code ? (
            <p className="m-0 text-pretty text-kumo-danger">
              {REFUSALS.has(code) ? c(`refusal_${code}` as "refusal_COMMANDS_INVALID") : code}
              {line ? ` · ${c("refusedLine", { id: line })}` : null}
            </p>
          ) : !device.online ? (
            <p className="m-0 text-pretty text-kumo-subtle">{t("commandsOffline")}</p>
          ) : null}
        </div>
      ) : (
        <Quiet icon={<ListBulletsIcon size={16} className="shrink-0" aria-hidden />}>{t("noCommandSet")}</Quiet>
      )}
      {staff ? (
        <>
          <Button variant="secondary" size="sm" icon={PaperPlaneTiltIcon} className="self-start" onClick={() => setSending(true)}>
            {device.commandSet ? t("changeSet") : t("pickSet")}
          </Button>
          {sending ? <SendSet deviceIds={[device.deviceId]} current={device.commandSet?.id} open onOpenChange={setSending} /> : null}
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
  return (
    <BoardCard title={t("eventsTitle")}>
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

type Order = { path: "capture"; mode: "PHOTO" | "DETECT" } | { path: "time" };

/** Orders the board takes at once: a picture or a detection on a camera board, the server's clock for staff (KEHOACH 10.12). */
export function QuickCard({ device, staff }: { device: DeviceDetail; staff: boolean }) {
  const t = useTranslations("devices");
  const notify = useNotify();
  const camera = device.board === kCameraBoard;
  const give = useMutation({
    mutationFn: (order: Order) =>
      api<{ sentAt: string }>(`/devices/${device.deviceId}/${order.path}`, {
        method: "POST",
        json: order.path === "capture" ? { mode: order.mode } : undefined,
      }),
    onSuccess: (_sent, order) =>
      notify.done(order.path === "time" ? t("sentTime") : t(order.mode === "PHOTO" ? "sentPhoto" : "sentDetect"), t("sentHint")),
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
      className="w-full justify-start"
      disabled={!device.online || give.isPending}
      loading={busy(order)}
      onClick={() => give.mutate(order)}
    >
      {label}
    </Button>
  );
  return (
    <AsideCard title={t("quickTitle")}>
      <div className="flex flex-col gap-2">
        {camera ? button({ path: "capture", mode: "PHOTO" }, CameraIcon, t("quickPhoto")) : null}
        {camera ? button({ path: "capture", mode: "DETECT" }, ScanIcon, t("quickDetect")) : null}
        {staff ? button({ path: "time" }, ClockIcon, t("quickTime")) : null}
        {device.online ? null : <p className="m-0 text-sm text-kumo-subtle">{t("quickOffline")}</p>}
      </div>
    </AsideCard>
  );
}
