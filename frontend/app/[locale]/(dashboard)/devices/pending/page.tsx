"use client";

import { Button } from "@cloudflare/kumo";
import { CheckIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { AcceptDevices } from "@/components/devices/owner-dialogs";
import { useDeviceColumns } from "@/components/devices/shared";
import { DataTable } from "@/components/tables/data-table";
import { PageHeader } from "@/components/ui/page";
import { api } from "@/lib/api";
import { DEVICE_KEYS, type DeviceRow } from "@/lib/socket";

/** Boards on the broker that the registry has not taken in; pick many and take them in at once (KEHOACH 10.6). */
export default function PendingDevicesPage() {
  const t = useTranslations("devices");
  const devices = useQuery({ queryKey: DEVICE_KEYS.pending, queryFn: () => api<DeviceRow[]>("/devices/pending") });
  const columns = useDeviceColumns(false);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [taking, setTaking] = useState<DeviceRow[] | null>(null);
  return (
    <>
      <PageHeader title={t("pendingTitle")} description={t("pendingLead")} />
      <DataTable
        id="devices-pending"
        columns={columns}
        rows={devices.data}
        keyOf={(row) => row.deviceId}
        pending={devices.isPending}
        failed={devices.isError}
        onRetry={() => void devices.refetch()}
        empty={t("pendingEmpty")}
        emptyHint={t("pendingEmptyHint")}
        cardLead="device"
        cardTrailing="state"
        selectable
        chosen={chosen}
        onChosenChange={setChosen}
        onRowClick={(row) => setTaking([row])}
        bulk={(rows) => (
          <Button variant="primary" icon={CheckIcon} onClick={() => setTaking(rows)}>
            {t("accept", { count: rows.length })}
          </Button>
        )}
      />
      <AcceptDevices
        chosen={taking ?? []}
        open={taking !== null}
        onOpenChange={(open) => !open && setTaking(null)}
        onDone={() => setChosen(new Set())}
      />
    </>
  );
}
