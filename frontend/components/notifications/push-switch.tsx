"use client";

import { Banner, Switch } from "@cloudflare/kumo";
import { DeviceMobileIcon, InfoIcon, WarningIcon } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useState } from "react";

import { Failed } from "@/components/ui/failed";
import { useNotify } from "@/components/ui/notify";
import { SkeletonLine } from "@/components/ui/skeleton";
import { api, ApiError } from "@/lib/api";
import { pushHere } from "@/lib/auth";

type Standing = "reading" | "insecure" | "install" | "unsupported" | "serverOff" | "blocked" | "off" | "on";

/** The query keys of the push switch and the device list: the key the api pushes with, and the account's devices. */
export const PUSH_KEYS = {
  key: ["push", "key"] as const,
  devices: ["push", "devices"] as const,
  here: ["push", "devices", "here"] as const,
};

const kAgentMax = 200;

/** iOS pushes only to an app added to the home screen, and Safari outside it has no PushManager (KEHOACH 10.11). */
function iosOutsideTheApp(): boolean {
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const installed = window.matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
  return ios && !installed;
}

/** A VAPID key arrives base64url and the browser wants raw bytes. */
function toBytes(key: string): Uint8Array<ArrayBuffer> {
  const padded = (key + "=".repeat((4 - (key.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  const raw = window.atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let at = 0; at < raw.length; at += 1) {
    bytes[at] = raw.charCodeAt(at);
  }
  return bytes;
}

/** Hand the api this browser's subscription, in the language the lock screen should speak. */
function keep(device: PushSubscription, locale: string): Promise<unknown> {
  const keys = device.toJSON().keys ?? {};
  return api("/notifications/subscribe", {
    method: "POST",
    json: { endpoint: device.endpoint, p256dh: keys.p256dh, auth: keys.auth, userAgent: navigator.userAgent.slice(0, kAgentMax), locale },
  });
}

/** Push on or off for this browser, or the reason it cannot be turned on here (KEHOACH 10.11). */
export function PushSwitch() {
  const t = useTranslations("notices");
  const locale = useLocale();
  const notify = useNotify();
  const cache = useQueryClient();
  const [standing, setStanding] = useState<Standing>("reading");
  const key = useQuery({
    queryKey: PUSH_KEYS.key,
    staleTime: Infinity,
    queryFn: async () => (await api<{ publicKey: string | null }>("/notifications/push-key")).publicKey,
  });
  const publicKey = key.data;

  useEffect(() => {
    if (!window.isSecureContext) {
      setStanding("insecure");
      return;
    }
    if (iosOutsideTheApp()) {
      setStanding("install");
      return;
    }
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
      setStanding("unsupported");
      return;
    }
    if (publicKey === undefined) {
      return;
    }
    if (publicKey === null) {
      setStanding("serverOff");
      return;
    }
    let left = false;
    const read = async () => {
      if (Notification.permission === "denied") {
        setStanding("blocked");
        return;
      }
      const held = await pushHere();
      if (!held) {
        setStanding("off");
        return;
      }
      // Every visit hands the api the subscription again, so a new language or new keys reach it.
      const kept = await keep(held, locale).then(
        () => true,
        (fell: unknown) => !(fell instanceof ApiError && fell.code === "PUSH_ENDPOINT_TAKEN"),
      );
      // Another account's subscription left in this browser stops showing its notices here (KEHOACH 10.11).
      if (!kept) {
        await held.unsubscribe().catch(() => false);
      }
      if (!left) {
        setStanding(kept ? "on" : "off");
        void cache.invalidateQueries({ queryKey: PUSH_KEYS.devices });
      }
    };
    // A blocked permission is lifted in the browser's own settings, so look again on the way back.
    const back = () => {
      if (document.visibilityState === "visible") {
        void read();
      }
    };
    void read();
    document.addEventListener("visibilitychange", back);
    return () => {
      left = true;
      document.removeEventListener("visibilitychange", back);
    };
  }, [publicKey, locale, cache]);

  const turnOn = useMutation({
    mutationFn: async () => {
      const allowed = await Notification.requestPermission();
      if (allowed !== "granted") {
        setStanding(allowed === "denied" ? "blocked" : "off");
        return false;
      }
      await navigator.serviceWorker.register("/sw.js");
      const worker = await navigator.serviceWorker.ready;
      const device = await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toBytes(publicKey ?? "") });
      try {
        await keep(device, locale);
      } catch (fell) {
        await device.unsubscribe().catch(() => false);
        throw fell;
      }
      setStanding("on");
      return true;
    },
    onSuccess: (on) => {
      if (on) {
        notify.done(t("pushTurnedOn"));
      }
      void cache.invalidateQueries({ queryKey: PUSH_KEYS.devices });
    },
    onError: notify.failed,
  });

  const turnOff = useMutation({
    mutationFn: async () => {
      const held = await pushHere();
      if (held) {
        await api(`/notifications/subscribe?endpoint=${encodeURIComponent(held.endpoint)}`, { method: "DELETE" });
        await held.unsubscribe();
      }
      setStanding("off");
    },
    onSuccess: () => {
      notify.done(t("pushTurnedOff"));
      void cache.invalidateQueries({ queryKey: PUSH_KEYS.devices });
    },
    onError: notify.failed,
  });

  if (standing === "install") {
    return <Banner variant="secondary" icon={<DeviceMobileIcon weight="fill" />} title={t("pushInstallTitle")} description={t("pushInstallSteps")} />;
  }
  if (standing === "insecure" || standing === "unsupported" || standing === "serverOff") {
    const why = { insecure: t("pushInsecure"), unsupported: t("pushUnsupported"), serverOff: t("pushServerOff") }[standing];
    return <Banner variant="secondary" icon={<InfoIcon weight="fill" />} description={why} />;
  }
  if (standing === "blocked") {
    return <Banner variant="alert" icon={<WarningIcon weight="fill" />} description={t("pushBlocked")} />;
  }
  if (standing === "reading") {
    return key.isError ? <Failed onRetry={() => void key.refetch()} /> : <SkeletonLine minWidth={40} maxWidth={40} />;
  }
  const busy = turnOn.isPending || turnOff.isPending;
  return (
    <Switch
      label={standing === "on" ? t("pushOn") : t("pushOff")}
      checked={standing === "on"}
      disabled={busy}
      transitioning={busy}
      onCheckedChange={(on: boolean) => (on ? turnOn.mutate() : turnOff.mutate())}
    />
  );
}
