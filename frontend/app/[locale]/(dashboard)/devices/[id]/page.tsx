"use client";

import { Button } from "@cloudflare/kumo";
import { CheckIcon, LinkSimpleIcon, PencilSimpleIcon, SlidersHorizontalIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useParams, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Suspense, useState, type ReactNode } from "react";

import { LatestCaptureCard } from "@/components/captures/capture-grid";
import {
  BoardCardLoading,
  CommandsCard,
  EventsCard,
  hasCamera,
  HealthCard,
  QuickOrders,
  SensorsCard,
  SoundCard,
  SpeakersCard,
} from "@/components/devices/device-cards";
import { AcceptDevices, ClaimLink, EditDevice, SetConfig } from "@/components/devices/owner-dialogs";
import { ChipLabel, OnlinePill, useSeen } from "@/components/devices/shared";
import { useCrumb } from "@/components/nav/breadcrumb";
import { OfferBanner, UpdateBoardButton, useBoardUpdate, VersionMark } from "@/components/releases/rollout";
import { Failed } from "@/components/ui/failed";
import { AsideCard, Facts, PageHeader, PageLayout } from "@/components/ui/page";
import { StatePill } from "@/components/ui/pill";
import { SkeletonLine } from "@/components/ui/skeleton";
import { useRouter } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { useSession } from "@/lib/auth";
import { DEVICE_KEYS, type DeviceDetail } from "@/lib/socket";

const kFactRows = 6;
// Facets of one board, as face attendance's employee page splits a record whose cards outgrow a page (KEHOACH 10.12).
const TABS = ["status", "commands", "events"] as const;
type Tab = (typeof TABS)[number];
const TAB_KEY = { status: "tabStatus", commands: "tabCommands", events: "tabEvents" } as const;

function Device() {
  const t = useTranslations("devices");
  const common = useTranslations("common");
  const { id } = useParams<{ id: string }>();
  const search = useSearchParams();
  const router = useRouter();
  const { user } = useSession();
  const staff = user?.role !== "USER";
  const seen = useSeen();
  const [editing, setEditing] = useState(false);
  const [taking, setTaking] = useState(false);
  const [linking, setLinking] = useState(false);
  const [configuring, setConfiguring] = useState(false);
  const device = useQuery({ queryKey: DEVICE_KEYS.one(id), queryFn: () => api<DeviceDetail>(`/devices/${id}`) });
  const held = device.data;
  const update = useBoardUpdate(id, staff && held?.status === "ACTIVE");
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
  const shown = TABS.filter((one) => one !== "commands" || !waiting);
  const asked = search.get("tab") as Tab | null;
  const tab: Tab = asked && shown.includes(asked) ? asked : "status";
  const pick = (next: string) => router.replace(next === "status" ? `/devices/${id}` : `/devices/${id}?tab=${next}`, { scroll: false });
  const quick = held !== undefined && (staff || hasCamera(held));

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
        tabs={shown.map((one) => ({ value: one, label: t(TAB_KEY[one]) }))}
        tab={tab}
        onTab={pick}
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
                  [
                    t("colFw"),
                    <span key="f" className="flex flex-wrap items-center justify-end gap-1.5">
                      <span className="font-mono text-sm">{held.fwVersion ?? common("empty")}</span>
                      <VersionMark update={update.data} kind="FIRMWARE" />
                    </span>,
                  ],
                  [
                    t("models"),
                    <span key="m" className="flex flex-wrap items-center justify-end gap-1.5">
                      <span className="font-mono text-sm">{held.modelsVersion ?? common("empty")}</span>
                      <VersionMark update={update.data} kind="MODELS" />
                    </span>,
                  ],
                  ...(hasCamera(held)
                    ? ([
                        [
                          t("vision"),
                          <span key="v" className="flex flex-wrap items-center justify-end gap-1.5">
                            <span className="font-mono text-sm">{held.visionVersion ?? common("empty")}</span>
                            <VersionMark update={update.data} kind="VISION" />
                          </span>,
                        ],
                      ] as [string, ReactNode][])
                    : []),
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
          quick || staff ? (
            <AsideCard title={t("actionsTitle")}>
              <div className="flex flex-col gap-3">
                {held && quick ? <QuickOrders device={held} staff={staff} /> : null}
                {staff ? (
                  <div className={quick ? "flex flex-col border-t border-kumo-hairline pt-2" : "flex flex-col"}>
                    <UpdateBoardButton deviceId={id} update={update.data} />
                    <Button variant="ghost" size="sm" icon={PencilSimpleIcon} className="justify-start" disabled={!held} onClick={() => setEditing(true)}>
                      {t("edit")}
                    </Button>
                    <Button variant="ghost" size="sm" icon={SlidersHorizontalIcon} className="justify-start" disabled={!held} onClick={() => setConfiguring(true)}>
                      {t("configEdit")}
                    </Button>
                    {held && !held.owner ? (
                      <Button variant="ghost" size="sm" icon={LinkSimpleIcon} className="justify-start" onClick={() => setLinking(true)}>
                        {t("claimLink")}
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </AsideCard>
          ) : null
        }
      >
        {held ? (
          <div className="flex flex-col gap-6">
            {tab === "status" ? (
              <>
                <OfferBanner update={update.data} />
                <HealthCard device={held} />
                {held.telemetry ? <SoundCard device={held} /> : null}
                {held.sensors ? <SensorsCard device={held} /> : null}
                <LatestCaptureCard deviceId={held.deviceId} camera={hasCamera(held)} />
              </>
            ) : null}
            {tab === "commands" ? (
              <>
                <CommandsCard device={held} staff={staff} />
                <SpeakersCard device={held} />
              </>
            ) : null}
            {tab === "events" ? <EventsCard device={held} /> : null}
          </div>
        ) : (
          <div className="flex flex-col gap-6">
            <BoardCardLoading title={t("healthTitle")} rows={4} />
            <BoardCardLoading title={t("sensorsTitle")} rows={3} />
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

/** One board, as face attendance's kiosk page: its facets under underline tabs, its record and orders on the right (KEHOACH 10.12). */
export default function DevicePage() {
  return (
    <Suspense>
      <Device />
    </Suspense>
  );
}
