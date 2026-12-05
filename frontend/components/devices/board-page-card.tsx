"use client";

import { Button, LinkButton } from "@cloudflare/kumo";
import { ArrowSquareOutIcon, ArrowsClockwiseIcon } from "@phosphor-icons/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { useNotify } from "@/components/ui/notify";
import { AsideCard, Facts } from "@/components/ui/page";
import { api } from "@/lib/api";
import { useSession } from "@/lib/auth";
import { DEVICE_KEYS, type DeviceDetail } from "@/lib/socket";

interface WebPin {
  pin: string;
  sent: boolean;
}

/** Trang của board: where its own page answers and the password of its settings, which exists only while the board has an
 *  owner, for staff and the owner (KEHOACH 10.7). */
export function BoardPageCard({ device }: { device: DeviceDetail }) {
  const t = useTranslations("boardWork");
  const cache = useQueryClient();
  const notify = useNotify();
  const renew = useMutation({
    mutationFn: () => api<WebPin>(`/devices/${device.deviceId}/web-pin`, { method: "POST" }),
    onSuccess: (done) => {
      void cache.invalidateQueries({ queryKey: DEVICE_KEYS.one(device.deviceId) });
      notify.done(done.sent ? t("pinSent", { pin: done.pin }) : t("pinWaiting", { pin: done.pin }));
    },
    onError: notify.failed,
  });
  const { user } = useSession();
  const staff = user?.role !== "USER";
  const address = device.ip && device.online ? `http://${device.ip}/` : null;
  const owned = device.owner !== null;
  return (
    <AsideCard title={t("pageTitle")}>
      <div className="flex flex-col gap-3">
        {address ? (
          <LinkButton href={address} target="_blank" rel="noreferrer" variant="secondary" icon={ArrowSquareOutIcon} className="justify-center">
            {t("pageOpen")}
          </LinkButton>
        ) : (
          <Button variant="secondary" icon={ArrowSquareOutIcon} className="justify-center" disabled>
            {t("pageNoAddress")}
          </Button>
        )}
        <Facts
          rows={[
            ...(staff && address
              ? ([[t("pageAddress"), <span key="a" className="font-mono text-sm">{address}</span>]] as [string, ReactNode][])
              : []),
            [
              t("pagePassword"),
              device.webPin ? (
                <span key="p" className="flex flex-col items-end">
                  <span className="font-mono text-base tracking-widest tabular-nums">{device.webPin}</span>
                  <span className="text-xs text-kumo-subtle">{device.webPinSent ? t("pinOnBoard") : t("pinNotYet")}</span>
                </span>
              ) : (
                <span key="p" className="text-kumo-subtle">
                  {owned ? t("pinNone") : t("pinNoOwner")}
                </span>
              ),
            ],
          ]}
        />
        <p className="m-0 text-sm text-pretty text-kumo-subtle">{owned ? t("pageHint") : t("pageHintNoOwner")}</p>
        {owned && (
          <Button variant="ghost" size="sm" icon={ArrowsClockwiseIcon} className="justify-start" loading={renew.isPending} onClick={() => renew.mutate()}>
            {t("pinRenew")}
          </Button>
        )}
      </div>
    </AsideCard>
  );
}
