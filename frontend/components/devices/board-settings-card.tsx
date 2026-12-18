"use client";

import { Banner, Button, Input, LayerDialog } from "@cloudflare/kumo";
import {
  ArrowClockwiseIcon,
  CaretRightIcon,
  CheckIcon,
  LockSimpleIcon,
  PlusIcon,
  SpeakerHighIcon,
  SpeakerLowIcon,
  WarningCircleIcon,
  WifiHighIcon,
  WifiLowIcon,
  WifiMediumIcon,
} from "@phosphor-icons/react";
import { useMutation } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { BoardCard } from "@/components/devices/device-cards";
import { useNotify } from "@/components/ui/notify";
import { Facts } from "@/components/ui/page";
import { api } from "@/lib/api";
import { useSession } from "@/lib/auth";
import { useFault } from "@/lib/fault";
import type { DeviceDetail } from "@/lib/socket";

interface Network {
  ssid: string;
  rssiDbm: number;
  secure: boolean;
}

interface Wifi {
  joined: boolean;
  ssid?: string;
  ip?: string;
  rssiDbm?: number;
  info?: { netmask: string; gateway: string; dns?: string; channel: number; bssid: string; security: string };
  known: { ssid: string; secure: boolean }[];
  networks: Network[];
  scanning: boolean;
  last?: { op: "JOIN" | "FORGET"; ssid: string; result: string };
}

const kStrong = -60;
const kFair = -75;
const kVolumeFloor = 20;
// The strongest few networks first; the rest wait behind a button, as a scan in a block of flats hears dozens.
const kHeardShown = 6;
const ROW = "flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-start hover:bg-kumo-tint disabled:cursor-not-allowed disabled:opacity-50";

function SignalIcon({ rssi }: { rssi: number }) {
  if (rssi >= kStrong) return <WifiHighIcon size={18} aria-hidden />;
  if (rssi >= kFair) return <WifiMediumIcon size={18} aria-hidden />;
  return <WifiLowIcon size={18} aria-hidden />;
}

/** Cài đặt board: the volume of a board with a speaker and the Wi-Fi of a board with its own page, set from anywhere
 *  through the server, for its owner and staff (KEHOACH 10.6). The board's own page keeps the first run, linking an
 *  account and recording. */
export function BoardSettingsCard({ device }: { device: DeviceDetail }) {
  const t = useTranslations("boardSettings");
  const { user } = useSession();
  const staff = user?.role !== "USER";
  const wifi = (device.wifi ?? null) as Wifi | null;
  const offline = !device.online;
  const speaker = device.features.includes("speaker");
  const page = device.features.includes("board_page");
  const [joining, setJoining] = useState<{ ssid: string; secure: boolean; typed: boolean } | null>(null);
  const [forgetting, setForgetting] = useState<string | null>(null);
  const summary = [
    !speaker ? null : typeof device.volumePercent === "number" ? t("summaryVolume", { value: device.volumePercent }) : t("summaryVolumeUnknown"),
    !page ? null : wifi === null ? t("summaryWifiUnknown") : wifi.joined && wifi.ssid ? t("summaryWifi", { ssid: wifi.ssid }) : t("summaryNoWifi"),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <BoardCard title={t("title")} summary={summary} section="settings">
      <div className="flex flex-col gap-5">
        {offline ? <Banner variant="alert" icon={<WarningCircleIcon weight="fill" />} title={t("offline")} /> : null}
        {speaker ? <Volume device={device} disabled={offline} /> : null}
        {page ? (
          <section className="flex flex-col gap-3" aria-label={t("wifiTitle")}>
            <div className="flex items-center justify-between gap-3">
              <h3 className="m-0 text-base font-semibold">{t("wifiTitle")}</h3>
              {offline ? null : <Scan deviceId={device.deviceId} scanning={wifi?.scanning ?? false} />}
            </div>
            {wifi === null ? (
              <p className="m-0 text-sm text-kumo-subtle">{t("wifiUnknown")}</p>
            ) : offline ? (
              <>
                <p className="m-0 text-sm text-kumo-subtle">{t("heldOffline")}</p>
                <Held wifi={wifi} staff={staff} />
              </>
            ) : (
              <>
                <Held wifi={wifi} staff={staff} />
                <Last wifi={wifi} />
                <Known wifi={wifi} onJoin={(ssid, secure) => setJoining({ ssid, secure, typed: false })} onForget={setForgetting} />
                <Heard wifi={wifi} onJoin={(one) => setJoining({ ssid: one.ssid, secure: one.secure, typed: false })} />
                <button type="button" className={ROW + " text-kumo-link"} onClick={() => setJoining({ ssid: "", secure: true, typed: true })}>
                  <PlusIcon size={16} aria-hidden />
                  <span className="min-w-0 flex-1 truncate">{t("other")}</span>
                </button>
              </>
            )}
            <p className="m-0 text-sm text-pretty text-kumo-subtle">{t("wifiHint")}</p>
          </section>
        ) : null}
      </div>
      {joining ? <JoinDialog deviceId={device.deviceId} chosen={joining} remembered={(wifi?.known ?? []).some((one) => one.ssid === joining.ssid)} onClose={() => setJoining(null)} /> : null}
      <ForgetDialog deviceId={device.deviceId} ssid={forgetting} onClose={() => setForgetting(null)} />
    </BoardCard>
  );
}

function Volume({ device, disabled }: { device: DeviceDetail; disabled: boolean }) {
  const t = useTranslations("boardSettings");
  const notify = useNotify();
  const [draft, setDraft] = useState<number | null>(null);
  const shown = draft ?? device.volumePercent ?? 100;
  const save = useMutation({
    mutationFn: (value: number) => api(`/devices/${device.deviceId}/volume`, { method: "POST", json: { value } }),
    onSuccess: () => notify.done(t("volumeSent")),
    onError: (fell) => {
      setDraft(null);
      notify.failed(fell);
    },
  });
  return (
    <section className="flex flex-col gap-2" aria-label={t("volumeTitle")}>
      <div className="flex items-center justify-between gap-3">
        <h3 className="m-0 text-base font-semibold">{t("volumeTitle")}</h3>
        <span className="text-sm text-kumo-subtle tabular-nums">{device.volumePercent === null ? t("volumeUnknown") : `${shown}%`}</span>
      </div>
      <div className="flex items-center gap-3">
        <SpeakerLowIcon size={18} aria-hidden className="text-kumo-subtle" />
        <input
          type="range"
          min={0}
          max={100}
          step={5}
          value={shown}
          disabled={disabled || save.isPending}
          aria-label={t("volumeTitle")}
          aria-valuetext={`${shown}%`}
          className="h-11 w-full cursor-pointer accent-[var(--color-kumo-brand)] disabled:cursor-not-allowed"
          onChange={(event) => setDraft(Math.max(kVolumeFloor, Number(event.target.value)))}
          onPointerUp={() => draft !== null && save.mutate(draft)}
          onKeyUp={() => draft !== null && save.mutate(draft)}
        />
        <SpeakerHighIcon size={18} aria-hidden className="text-kumo-subtle" />
      </div>
      <p className="m-0 text-sm text-kumo-subtle">{t("volumeHint")}</p>
    </section>
  );
}

function Scan({ deviceId, scanning }: { deviceId: string; scanning: boolean }) {
  const t = useTranslations("boardSettings");
  const notify = useNotify();
  const scan = useMutation({
    mutationFn: () => api(`/devices/${deviceId}/wifi/scan`, { method: "POST" }),
    onSuccess: () => notify.done(t("scanSent")),
    onError: notify.failed,
  });
  return (
    <Button variant="secondary" size="sm" icon={ArrowClockwiseIcon} loading={scan.isPending || scanning} onClick={() => scan.mutate()}>
      {scanning ? t("scanning") : t("scan")}
    </Button>
  );
}

function Held({ wifi, staff }: { wifi: Wifi; staff: boolean }) {
  const t = useTranslations("boardSettings");
  if (!wifi.joined || !wifi.ssid) {
    return <p className="m-0 text-sm text-kumo-subtle">{t("notJoined")}</p>;
  }
  const info = wifi.info;
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-kumo-hairline p-3">
      <div className="flex items-center gap-2">
        <CheckIcon size={18} weight="bold" className="text-kumo-brand" aria-hidden />
        <span className="min-w-0 flex-1 truncate font-medium">{wifi.ssid}</span>
        {wifi.rssiDbm !== undefined ? <SignalIcon rssi={wifi.rssiDbm} /> : null}
      </div>
      {staff && info ? (
        <Facts
          rows={[
            [t("ip"), <span key="ip" className="font-mono text-sm">{wifi.ip ?? "—"}</span>],
            [t("gateway"), <span key="gw" className="font-mono text-sm">{info.gateway}</span>],
            [t("channel"), String(info.channel)],
            [t("signal"), wifi.rssiDbm !== undefined ? `${wifi.rssiDbm} dBm` : "—"],
          ]}
        />
      ) : null}
    </div>
  );
}

function Last({ wifi }: { wifi: Wifi }) {
  const t = useTranslations("boardSettings");
  const last = wifi.last;
  if (!last) return null;
  const good = last.result === "OK";
  const key = `last${last.op}${last.result}` as Parameters<typeof t>[0];
  return (
    <Banner
      variant={good ? "default" : "alert"}
      icon={good ? <CheckIcon weight="bold" /> : <WarningCircleIcon weight="fill" />}
      title={t.has(key) ? t(key, { ssid: last.ssid }) : t("lastOther", { ssid: last.ssid, result: last.result })}
    />
  );
}

function Known({ wifi, onJoin, onForget }: { wifi: Wifi; onJoin: (ssid: string, secure: boolean) => void; onForget: (ssid: string) => void }) {
  const t = useTranslations("boardSettings");
  const others = wifi.known.filter((one) => !(wifi.joined && one.ssid === wifi.ssid));
  if (others.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <h4 className="m-0 text-sm font-medium text-kumo-subtle">{t("known")}</h4>
      <ul className="m-0 flex list-none flex-col divide-y divide-kumo-hairline p-0">
        {others.map((one) => (
          <li key={one.ssid} className="flex items-center gap-2">
            <button type="button" className={ROW} onClick={() => onJoin(one.ssid, false)}>
              <span className="min-w-0 flex-1 truncate">{one.ssid}</span>
              {one.secure ? <LockSimpleIcon size={16} className="shrink-0 text-kumo-subtle" aria-label={t("secure")} /> : null}
              <CaretRightIcon size={14} className="shrink-0 text-kumo-subtle" aria-hidden />
            </button>
            <Button variant="ghost" size="sm" onClick={() => onForget(one.ssid)}>
              {t("forget")}
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Heard({ wifi, onJoin }: { wifi: Wifi; onJoin: (one: Network) => void }) {
  const t = useTranslations("boardSettings");
  const [all, setAll] = useState(false);
  const known = new Set(wifi.known.map((one) => one.ssid));
  const heard = wifi.networks.filter((one) => one.ssid !== wifi.ssid && !known.has(one.ssid)).sort((a, b) => b.rssiDbm - a.rssiDbm);
  const shown = all ? heard : heard.slice(0, kHeardShown);
  return (
    <div className="flex flex-col gap-1">
      <h4 className="m-0 text-sm font-medium text-kumo-subtle">{t("heard")}</h4>
      {heard.length === 0 ? (
        <p className="m-0 text-sm text-kumo-subtle">{wifi.scanning ? t("scanning") : t("heardNone")}</p>
      ) : (
        <ul className="m-0 flex list-none flex-col divide-y divide-kumo-hairline p-0">
          {shown.map((one) => (
            <li key={one.ssid}>
              <button type="button" className={ROW} onClick={() => onJoin(one)}>
                <span className="min-w-0 flex-1 truncate">{one.ssid}</span>
                {one.secure ? <LockSimpleIcon size={16} className="shrink-0 text-kumo-subtle" aria-label={t("secure")} /> : null}
                <SignalIcon rssi={one.rssiDbm} />
                <CaretRightIcon size={14} className="shrink-0 text-kumo-subtle" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      {heard.length > shown.length ? (
        <div>
          <Button variant="ghost" size="sm" onClick={() => setAll(true)}>
            {t("heardMore", { count: heard.length - shown.length })}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function JoinDialog({
  deviceId,
  chosen,
  remembered,
  onClose,
}: {
  deviceId: string;
  chosen: { ssid: string; secure: boolean; typed: boolean };
  remembered: boolean;
  onClose: () => void;
}) {
  const t = useTranslations("boardSettings");
  const common = useTranslations("common");
  const notify = useNotify();
  const faultOf = useFault();
  const [ssid, setSsid] = useState(chosen.ssid);
  const [password, setPassword] = useState("");
  const asksPassword = chosen.typed || (chosen.secure && !remembered);
  const join = useMutation({
    mutationFn: () => api(`/devices/${deviceId}/wifi/join`, { method: "POST", json: { ssid: ssid.trim(), ...(password ? { password } : {}) } }),
    onSuccess: () => {
      setPassword("");
      notify.done(t("joinSent", { ssid: ssid.trim() }), t("joinSentHint"));
      onClose();
    },
  });
  const ready = ssid.trim().length > 0 && (!asksPassword || password.length === 0 || password.length >= 8);
  return (
    <LayerDialog.Root open onOpenChange={(open) => (open ? null : onClose())} dismissDisabled={join.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{chosen.typed ? t("otherTitle") : t("joinTitle", { ssid: chosen.ssid })}</LayerDialog.Title>
        <LayerDialog.Description>{t("joinLead")}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            {chosen.typed ? <Input label={t("ssid")} value={ssid} maxLength={32} onChange={(event) => setSsid(event.target.value)} /> : null}
            {asksPassword ? (
              <Input
                label={t("password")}
                type="password"
                autoComplete="off"
                value={password}
                maxLength={64}
                onChange={(event) => setPassword(event.target.value)}
                description={t("passwordHint")}
              />
            ) : null}
            {join.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(join.error)} /> : null}
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary loading={join.isPending} disabled={!ready} onClick={() => join.mutate()}>
            {t("join")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}

function ForgetDialog({ deviceId, ssid, onClose }: { deviceId: string; ssid: string | null; onClose: () => void }) {
  const t = useTranslations("boardSettings");
  const common = useTranslations("common");
  const notify = useNotify();
  const faultOf = useFault();
  const forget = useMutation({
    mutationFn: (name: string) => api(`/devices/${deviceId}/wifi/forget`, { method: "POST", json: { ssid: name } }),
    onSuccess: () => {
      notify.done(t("forgetSent", { ssid: ssid ?? "" }));
      onClose();
    },
  });
  return (
    <LayerDialog.Alert
      open={ssid !== null}
      onOpenChange={(open) => {
        if (!open) {
          forget.reset();
          onClose();
        }
      }}
      dismissDisabled={forget.isPending}
    >
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("forgetTitle", { ssid: ssid ?? "" })}</LayerDialog.Title>
        <LayerDialog.Description>{t("forgetWarn")}</LayerDialog.Description>
        <LayerDialog.Body>
          {forget.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(forget.error)} /> : <span />}
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary variant="destructive" loading={forget.isPending} onClick={() => ssid && forget.mutate(ssid)}>
            {t("forget")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Alert>
  );
}
