"use client";

import { Button } from "@cloudflare/kumo";
import { CheckIcon, LinkSimpleIcon, PencilSimpleIcon, SlidersHorizontalIcon, TicketIcon } from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Suspense, useEffect, useState, type ReactNode } from "react";

import { LatestCaptureCard } from "@/components/captures/capture-grid";
import {
  BoardCard,
  BoardCardLoading,
  BoardSections,
  CommandsCard,
  EventsCard,
  HardwareCard,
  HealthCard,
  QuickOrders,
  SensorsCard,
  SoundCard,
  SpeakersCard,
} from "@/components/devices/device-cards";
import { BoardPageCard } from "@/components/devices/board-page-card";
import { BoardSettingsCard } from "@/components/devices/board-settings-card";
import { BoardRecordersCard } from "@/components/speakers/board-work";
import { AcceptDevices, ClaimLink, EditDevice, SetConfig, TicketReset } from "@/components/devices/owner-dialogs";
import { CHIP_NAME, ChipLabel, FeaturePills, OnlinePill, useSeen } from "@/components/devices/shared";
import { useCrumb } from "@/components/nav/breadcrumb";
import { BoardUpdateCard, ChangeRelease } from "@/components/releases/rollout";
import { VisionSwitchCard } from "@/components/releases/vision-switch";
import type { ReleaseKind } from "@/components/releases/shared";
import { Failed, isGone } from "@/components/ui/failed";
import { AsideCard, Facts, PageHeader, PageLayout } from "@/components/ui/page";
import { StatePill } from "@/components/ui/pill";
import { SkeletonLine } from "@/components/ui/skeleton";
import { api } from "@/lib/api";
import { useSession } from "@/lib/auth";
import type { Feature } from "@/lib/generated/features";
import { DEVICE_KEYS, NOTICE_KEYS, type DeviceDetail } from "@/lib/socket";

const kFactRows = 6;

function Device() {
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
  const [unticketing, setUnticketing] = useState(false);
  const device = useQuery({ queryKey: DEVICE_KEYS.one(id), queryFn: () => api<DeviceDetail>(`/devices/${id}`) });
  const held = device.data;
  const cache = useQueryClient();

  // Opening a board reads the reader's notices about it, quietly (KEHOACH 10.11).
  useEffect(() => {
    api<{ changed: number }>("/notifications/read", { method: "POST", json: { deviceId: id } }).then(
      (marked) => marked.changed > 0 && void cache.invalidateQueries({ queryKey: NOTICE_KEYS.all }),
      () => undefined,
    );
  }, [id, cache]);
  useCrumb(held ? (held.name ?? held.deviceId) : isGone(device.error) ? common("goneTitle") : device.isError ? id : undefined);

  if (device.isError) {
    return (
      <>
        <PageHeader title={id} />
        <Failed onRetry={() => void device.refetch()} error={device.error} back={{ href: "/devices", label: t("title") }} />
      </>
    );
  }

  const waiting = held?.status === "PENDING";
  const active = held?.status === "ACTIVE";
  // Every card and order below is picked by what the board reports it can do, never by its kind (KEHOACH 10.6).
  const can = (feature: Feature) => held?.features.includes(feature) ?? false;
  const quick = held !== undefined && (staff || can("camera"));
  const version =(one: DeviceDetail, value: string | null, kind: ReleaseKind) => (
    <span key={kind} className="inline-flex items-baseline justify-end gap-2">
      <span className="font-mono text-sm">{value ?? common("empty")}</span>
      {active && can("ota") && one.chip && one.board ? <ChangeRelease device={one} kind={kind} /> : null}
    </span>
  );
  const factRows = (one: DeviceDetail): [string, ReactNode][] =>
    staff
      ? [
          [t("registry"), <StatePill key="s" tone={waiting ? "waiting" : "good"}>{t(`status${one.status}`)}</StatePill>],
          [t("owner"), one.owner ? one.owner.name : <span className="text-kumo-subtle">{t("ownerNone")}</span>],
          [t("project"), one.project ? one.project.name : <span className="text-kumo-subtle">{t("projectNone")}</span>],
          [t("chip"), <ChipLabel key="c" chip={one.chip} board={one.board} />],
          [t("features"), <FeaturePills key="p" features={one.features} />],
          [t("colFw"), version(one, one.fwVersion, "FIRMWARE")],
          [t("models"), version(one, one.modelsVersion, "MODELS")],
          ...(can("camera") ? ([[t("vision"), version(one, one.visionVersion, "VISION")]] as [string, ReactNode][]) : []),
          [t("colSeen"), seen(one.lastSeenAt)],
        ]
      : [[t("colSeen"), seen(one.lastSeenAt)]];
  // The folded row's line: who holds it, what runs on it, when it was last heard.
  const factsLine = (one: DeviceDetail) =>
    [
      staff ? (one.owner?.name ?? t("ownerNone")) : null,
      staff ? one.project?.name : null,
      staff && one.chip ? (CHIP_NAME[one.chip] ?? one.chip) : null,
      staff ? one.fwVersion : null,
      one.lastSeenAt ? t("heardWhen", { when: seen(one.lastSeenAt) }) : seen(null),
    ]
      .filter(Boolean)
      .join(" · ");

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
          <div className="hidden @5xl/page:block">
            <AsideCard title={t("factsTitle")}>
              {held ? (
                <Facts rows={factRows(held)} />
              ) : (
                <div className="flex flex-col gap-3">
                  {Array.from({ length: kFactRows }, (_, at) => (
                    <SkeletonLine key={at} minWidth={25} maxWidth={50} />
                  ))}
                </div>
              )}
            </AsideCard>
          </div>
        }
        extra={
          quick || staff ? (
            <>
            {held && active && can("board_page") ? <BoardPageCard device={held} /> : null}
            <AsideCard title={t("actionsTitle")}>
              <div className="flex flex-col gap-3">
                {held && quick ? <QuickOrders device={held} staff={staff} /> : null}
                {staff ? (
                  <div className={quick ? "flex flex-col gap-2 border-t border-kumo-hairline pt-3" : "flex flex-col gap-2"}>
                    <Button variant="secondary" icon={PencilSimpleIcon} className="w-full justify-start" disabled={!held} onClick={() => setEditing(true)}>
                      {t("edit")}
                    </Button>
                    {held && !held.owner ? (
                      <Button variant="secondary" icon={LinkSimpleIcon} className="w-full justify-start" onClick={() => setLinking(true)}>
                        {t("claimLink")}
                      </Button>
                    ) : null}
                    <Button variant="secondary" icon={SlidersHorizontalIcon} className="w-full justify-start" disabled={!held} onClick={() => setConfiguring(true)}>
                      {t("configEdit")}
                    </Button>
                    {active ? (
                      <div className="mt-1 border-t border-kumo-hairline pt-3">
                        <Button variant="secondary-destructive" icon={TicketIcon} className="w-full justify-start" onClick={() => setUnticketing(true)}>
                          {t("ticketReset")}
                        </Button>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </AsideCard>
            </>
          ) : null
        }
      >
        {held ? (
          <div className="flex flex-col gap-6">
            {can("camera") ? <LatestCaptureCard deviceId={held.deviceId} camera /> : null}
            <BoardSections>
              <BoardCard title={t("factsTitle")} summary={factsLine(held)} className="@5xl/page:hidden">
                <Facts rows={factRows(held)} />
              </BoardCard>
              {staff && active && can("ota") ? <BoardUpdateCard device={held} /> : null}
              {staff && active && can("ota") && can("camera") ? <VisionSwitchCard device={held} /> : null}
              {!waiting && can("voice") ? <CommandsCard device={held} staff={staff} /> : null}
              {!waiting && can("voice") ? <SpeakersCard device={held} /> : null}
              {active && can("samples") ? <BoardRecordersCard deviceId={held.deviceId} board={held.name ?? held.deviceId} staff={staff} owned={held.owner !== null} /> : null}
              {!waiting && (can("speaker") || can("board_page")) ? <BoardSettingsCard device={held} /> : null}
              <EventsCard device={held} />
              {staff ? <HealthCard device={held} /> : null}
              {staff ? <HardwareCard device={held} /> : null}
              {held.telemetry ? <SoundCard device={held} /> : null}
              {can("sensors") ? <SensorsCard device={held} staff={staff} /> : null}
            </BoardSections>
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
      {unticketing && held ? <TicketReset device={held} open onOpenChange={setUnticketing} /> : null}
      {staff && held ? <AcceptDevices chosen={[held]} open={taking} onOpenChange={setTaking} onDone={() => undefined} /> : null}
    </>
  );
}

/** One board, as face attendance's kiosk page: one page of cards in the order they are used, its record and orders on the
 *  right (KEHOACH 10.12). */
export default function DevicePage() {
  return (
    <Suspense>
      <Device />
    </Suspense>
  );
}
