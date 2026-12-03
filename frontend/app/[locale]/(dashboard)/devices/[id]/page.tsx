"use client";

import { Button, LayerCard, Tabs } from "@cloudflare/kumo";
import { PencilSimpleIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useParams } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";

import { EditDevice } from "@/components/devices/owner-dialogs";
import { ChipLabel, kib, numberOf, OnlinePill, useSeen } from "@/components/devices/shared";
import { useCrumb } from "@/components/nav/breadcrumb";
import { Failed } from "@/components/ui/failed";
import { PageHeader } from "@/components/ui/page";
import { SkeletonLine } from "@/components/ui/skeleton";
import { api } from "@/lib/api";
import { useSession } from "@/lib/auth";
import { DEVICE_KEYS, type DeviceDetail } from "@/lib/socket";

type Tab = "status" | "sensors" | "events";
const E7 = 1e7;
const E1 = 10;

function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="m-0 grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-base">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-kumo-subtle">{label}</dt>
          <dd className="m-0 tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function objectOf(held: Record<string, unknown> | null, key: string): Record<string, unknown> | null {
  const value = held?.[key];
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function listOf(held: Record<string, unknown> | null, key: string): number[] | null {
  const value = held?.[key];
  return Array.isArray(value) && value.every((one) => typeof one === "number") ? (value as number[]) : null;
}

function StatusTab({ device }: { device: DeviceDetail }) {
  const t = useTranslations("devices");
  const format = useFormatter();
  const seen = useSeen();
  const hb = device.heartbeat;
  const last = Array.isArray(device.telemetry?.samples) ? (device.telemetry.samples as Record<string, unknown>[]).at(-1) ?? null : null;
  if (!hb) {
    return <p className="m-0 text-kumo-subtle">{t("noHeartbeat")}</p>;
  }
  const uptime = numberOf(hb, "uptimeS");
  const load = listOf(hb, "coreLoadPct");
  const rows: [string, ReactNode][] = [
    [t("colChip"), <ChipLabel key="chip" chip={device.chip} board={device.board} />],
    [t("colFw"), <span key="fw" className="font-mono">{device.fwVersion ?? "—"}</span>],
    [t("models"), <span key="models" className="font-mono">{device.modelsVersion ?? "—"}</span>],
    [t("uptime"), uptime === undefined ? "—" : format.number(uptime / 3600, { maximumFractionDigits: 1 }) + " h"],
    [t("rssi"), numberOf(hb, "rssiDbm") === undefined ? "—" : `${numberOf(hb, "rssiDbm")} dBm`],
    [t("heapNow"), kib(numberOf(hb, "heapInternalFree"))],
    [t("heapMin"), kib(numberOf(hb, "heapInternalMin"))],
    [t("psram"), kib(numberOf(hb, "heapPsramFree"))],
    [t("coreLoad"), load ? load.map((one) => `${one}%`).join(" · ") : "—"],
    [t("dropped"), `${numberOf(hb, "framesDropped") ?? 0} / ${numberOf(hb, "eventsDropped") ?? 0}`],
    [t("heartbeatAt"), seen(device.heartbeatAt)],
  ];
  if (last) {
    rows.push(
      [t("state"), String(device.telemetry?.state ?? "—")],
      [t("level"), `${String(last.levelDbfs)} dBFS`],
    );
  }
  return <Facts rows={rows} />;
}

function SensorsTab({ device }: { device: DeviceDetail }) {
  const t = useTranslations("devices");
  const seen = useSeen();
  const sensors = device.sensors;
  if (!sensors) {
    return <p className="m-0 text-kumo-subtle">{t("noSensors")}</p>;
  }
  const gps = objectOf(sensors, "gps");
  const ir = objectOf(sensors, "ir");
  const motion = objectOf(sensors, "motion");
  const adc = listOf(objectOf(sensors, "adc"), "channelsMv");
  const rows: [string, ReactNode][] = [];
  if (gps) {
    const fix = gps.hasFix === true;
    rows.push([fix ? t("gpsFix") : t("gpsNoFix"), fix ? `${(Number(gps.latE7) / E7).toFixed(6)}, ${(Number(gps.lonE7) / E7).toFixed(6)}` : "—"]);
    rows.push([t("satellites"), `${String(gps.satellites)} / ${String(gps.inView)}`]);
    if (gps.antennaOpen === true) {
      rows.push([t("antennaOpen"), "!"]);
    }
  }
  if (ir) {
    rows.push([t("ir"), ir.active === true ? t("irActive") : t("irIdle")], [t("irHits"), String(ir.hits)]);
  }
  if (motion && typeof motion.tempCE1 === "number") {
    rows.push([t("imuTemp"), `${(motion.tempCE1 / E1).toFixed(1)} °C`]);
  }
  if (adc) {
    rows.push([t("adc"), adc.join(" · ")]);
  }
  rows.push([t("sensorsAt"), seen(device.sensorsAt)]);
  return <Facts rows={rows} />;
}

function EventsTab({ device }: { device: DeviceDetail }) {
  const t = useTranslations("devices");
  const seen = useSeen();
  if (device.events.length === 0) {
    return <p className="m-0 text-kumo-subtle">{t("noEvents")}</p>;
  }
  return (
    <ul className="m-0 flex list-none flex-col divide-y divide-kumo-hairline p-0">
      {device.events.map((event) => {
        const score = event.payload.scorePermille;
        const what = [event.payload.commandId, typeof score === "number" ? t("eventScore", { score }) : null].filter(Boolean).join(" · ");
        return (
          <li key={event.id} className="flex items-baseline justify-between gap-4 py-2">
            <span className="min-w-0">
              <span className="font-medium">{event.kind}</span>
              {what ? <span className="ms-2 text-kumo-subtle">{what}</span> : null}
            </span>
            <span className="shrink-0 text-sm text-kumo-subtle">{seen(event.receivedAt)}</span>
          </li>
        );
      })}
    </ul>
  );
}

/** One board: its live state, sensors and events, kept current by the socket (KEHOACH 10.12). */
export default function DevicePage() {
  const t = useTranslations("devices");
  const { id } = useParams<{ id: string }>();
  const { user } = useSession();
  const [tab, setTab] = useState<Tab>("status");
  const [editing, setEditing] = useState(false);
  const device = useQuery({ queryKey: DEVICE_KEYS.one(id), queryFn: () => api<DeviceDetail>(`/devices/${id}`) });
  useCrumb(device.data ? (device.data.name ?? device.data.deviceId) : undefined);

  if (device.isError) {
    return <Failed onRetry={() => void device.refetch()} />;
  }
  if (!device.data) {
    return <SkeletonLine className="h-9 w-64" />;
  }
  const held = device.data;
  return (
    <>
      <PageHeader
        title={held.name ?? held.deviceId}
        description={held.name ? held.deviceId : undefined}
        meta={<OnlinePill online={held.online} />}
        actions={
          user?.role !== "USER" ? (
            <Button variant="secondary" icon={PencilSimpleIcon} onClick={() => setEditing(true)}>
              {t("edit")}
            </Button>
          ) : undefined
        }
      />
      <div className="mb-4">
        <Tabs
          variant="segmented"
          value={tab}
          onValueChange={(next) => setTab(next as Tab)}
          tabs={[
            { value: "status", label: t("tabStatus") },
            { value: "sensors", label: t("tabSensors") },
            { value: "events", label: t("tabEvents") },
          ]}
        />
      </div>
      <LayerCard className="p-6">
        {tab === "status" ? <StatusTab device={held} /> : null}
        {tab === "sensors" ? <SensorsTab device={held} /> : null}
        {tab === "events" ? <EventsTab device={held} /> : null}
      </LayerCard>
      {editing ? <EditDevice device={held} open={editing} onOpenChange={setEditing} /> : null}
    </>
  );
}
