"use client";

import { Button } from "@cloudflare/kumo";
import { PlusIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { AddDevices } from "@/components/devices/add-devices";
import { useDeviceColumns } from "@/components/devices/shared";
import { DataTable } from "@/components/tables/data-table";
import { PageHeader } from "@/components/ui/page";
import { StatePill } from "@/components/ui/pill";
import { api } from "@/lib/api";
import { useSession } from "@/lib/auth";
import { DEVICE_KEYS, useLinkState, type DeviceRow } from "@/lib/socket";

/** The registry: boards taken in, online first, kept current by the socket (KEHOACH 10.6, 10.12). */
export default function DevicesPage() {
  const t = useTranslations("devices");
  const { user } = useSession();
  const staff = user?.role !== "USER";
  const link = useLinkState();
  const [adding, setAdding] = useState(false);
  const devices = useQuery({ queryKey: DEVICE_KEYS.list, queryFn: () => api<DeviceRow[]>("/devices") });
  const columns = useDeviceColumns(staff);
  return (
    <>
      <PageHeader
        title={t("title")}
        description={t("lead")}
        meta={<StatePill tone={link === "live" ? "good" : "waiting"}>{link === "live" ? t("live") : t("reconnecting")}</StatePill>}
        actions={
          staff ? (
            <Button variant="primary" icon={PlusIcon} onClick={() => setAdding(true)}>
              {t("add")}
            </Button>
          ) : undefined
        }
      />
      <DataTable
        id="devices"
        columns={columns}
        rows={devices.data}
        keyOf={(row) => row.deviceId}
        pending={devices.isPending}
        failed={devices.isError}
        onRetry={() => void devices.refetch()}
        empty={t("empty")}
        emptyHint={t("emptyHint")}
        cardLead="device"
        cardTrailing="state"
        rowHref={(row) => `/devices/${row.deviceId}`}
      />
      {staff ? <AddDevices open={adding} onOpenChange={setAdding} /> : null}
    </>
  );
}
