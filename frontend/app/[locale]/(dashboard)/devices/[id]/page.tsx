"use client";

import { Button } from "@cloudflare/kumo";
import { CheckIcon, LinkSimpleIcon, PencilSimpleIcon, SlidersHorizontalIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { BoardCardLoading, CommandsCard, EventsCard, HealthCard, QuickCard, SensorsCard, SoundCard } from "@/components/devices/device-cards";
import { AcceptDevices, ClaimLink, EditDevice, SetConfig } from "@/components/devices/owner-dialogs";
import { ChipLabel, OnlinePill, useSeen } from "@/components/devices/shared";
import { useCrumb } from "@/components/nav/breadcrumb";
import { Failed } from "@/components/ui/failed";
import { AsideCard, Facts, PageHeader, PageLayout } from "@/components/ui/page";
import { StatePill } from "@/components/ui/pill";
import { SkeletonLine } from "@/components/ui/skeleton";
import { api } from "@/lib/api";
import { useSession } from "@/lib/auth";
import { DEVICE_KEYS, type DeviceDetail } from "@/lib/socket";

const kFactRows = 6;

/** One board, laid out as face attendance's kiosk page: cards of what it reports, its record and care on the right (KEHOACH 10.12). */
export default function DevicePage() {
  const t = useTranslations("devices");
  const common = useTranslations("common");
  const { id } = useParams<{ id: string }>();
  const { user } = useSession();
  const staff = user?.role !== "USER";
  const seen = useSeen();
  const [editing, setEditing] = useState(false);
  const [taking, setTaking] = useState(false);
  const [linking, setLinking] = useState(false);
  const [configuring, setConfiguring] = useState(false);
  const device = useQuery({ queryKey: DEVICE_KEYS.one(id), queryFn: () => api<DeviceDetail>(`/devices/${id}`) });
  const held = device.data;
  useCrumb(held ? (held.name ?? held.deviceId) : undefined);

  if (device.isError) {
    return (
      <>
        <PageHeader title={id} />
        <Failed onRetry={() => void device.refetch()} />
      </>
    );
  }

  const waiting = held?.status === "PENDING";
  return (
    <>
      <PageHeader
        title={held ? (held.name ?? held.deviceId) : id}
        description={held?.name ? <span className="font-mono text-base">{held.deviceId}</span> : undefined}
        meta={
          held ? (
            <>
              {waiting ? <StatePill tone="waiting">{t("statusPENDING")}</StatePill> : null}
              <OnlinePill online={held.online} />
            </>
          ) : undefined
        }
        actions={
          staff && waiting ? (
            <Button variant="primary" icon={CheckIcon} onClick={() => setTaking(true)}>
              {t("acceptOne")}
            </Button>
          ) : undefined
        }
      />

      <PageLayout
        aside={
          <AsideCard title={t("factsTitle")}>
            {held ? (
              <Facts
                rows={[
                  [t("registry"), <StatePill key="s" tone={waiting ? "waiting" : "good"}>{t(`status${held.status}`)}</StatePill>],
                  [t("owner"), held.owner ? held.owner.name : <span className="text-kumo-subtle">{t("ownerNone")}</span>],
                  [t("chip"), <ChipLabel key="c" chip={held.chip} board={held.board} />],
                  [t("colFw"), <span key="f" className="font-mono text-sm">{held.fwVersion ?? common("empty")}</span>],
                  [t("models"), <span key="m" className="font-mono text-sm">{held.modelsVersion ?? common("empty")}</span>],
                  [t("colSeen"), seen(held.lastSeenAt)],
                ]}
              />
            ) : (
              <div className="flex flex-col gap-3">
                {Array.from({ length: kFactRows }, (_, at) => (
                  <SkeletonLine key={at} minWidth={25} maxWidth={50} />
                ))}
              </div>
            )}
          </AsideCard>
        }
        extra={
          <>
            {held ? <QuickCard device={held} staff={staff} /> : null}
            {staff ? (
              <AsideCard title={t("careTitle")}>
                <div className="flex flex-col gap-2">
                  <Button variant="secondary" icon={PencilSimpleIcon} className="w-full justify-start" disabled={!held} onClick={() => setEditing(true)}>
                    {t("edit")}
                  </Button>
                  <Button variant="secondary" icon={SlidersHorizontalIcon} className="w-full justify-start" disabled={!held} onClick={() => setConfiguring(true)}>
                    {t("configEdit")}
                  </Button>
                  {held && !held.owner ? (
                    <Button variant="secondary" icon={LinkSimpleIcon} className="w-full justify-start" onClick={() => setLinking(true)}>
                      {t("claimLink")}
                    </Button>
                  ) : null}
                </div>
              </AsideCard>
            ) : null}
          </>
        }
      >
        {held ? (
          <div className="flex flex-col gap-6">
            <HealthCard device={held} />
            {waiting ? null : <CommandsCard device={held} staff={staff} />}
            <SoundCard device={held} />
            {held.sensors ? <SensorsCard device={held} /> : null}
            <EventsCard device={held} />
          </div>
        ) : (
          <div className="flex flex-col gap-6">
            <BoardCardLoading title={t("healthTitle")} rows={4} />
            <BoardCardLoading title={t("commandsTitle")} rows={2} />
            <BoardCardLoading title={t("soundTitle")} rows={1} />
            <BoardCardLoading title={t("eventsTitle")} rows={3} />
          </div>
        )}
      </PageLayout>

      {editing && held ? <EditDevice device={held} open={editing} onOpenChange={setEditing} /> : null}
      {linking && held ? <ClaimLink device={held} open onOpenChange={setLinking} /> : null}
      {configuring && held ? <SetConfig device={held} open onOpenChange={setConfiguring} /> : null}
      {staff && held ? <AcceptDevices chosen={[held]} open={taking} onOpenChange={setTaking} onDone={() => undefined} /> : null}
    </>
  );
}
