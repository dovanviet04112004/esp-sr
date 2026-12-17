"use client";

import { LayerCard } from "@cloudflare/kumo";
import { ScanIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useParams } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { Suspense, type ReactNode } from "react";

import { CaptureShow, CaptureStage, NoteBlock } from "@/components/captures/capture-viewer";
import { CapturePills, PERMILLE, QualityBanner, useClassName, useTakenAt, type CaptureDetail } from "@/components/captures/shared";
import { SensorFacts } from "@/components/devices/device-cards";
import { useCrumb } from "@/components/nav/breadcrumb";
import { Failed, isGone } from "@/components/ui/failed";
import { AsideCard, Facts, PageHeader, PageLayout } from "@/components/ui/page";
import { SkeletonLine } from "@/components/ui/skeleton";
import { Link } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { cn } from "@/lib/cn";
import { CAPTURE_KEYS } from "@/lib/socket";

const kFactRows = 6;
const MS_PER_S = 1000;

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <LayerCard>
      <LayerCard.Secondary>{title}</LayerCard.Secondary>
      <LayerCard.Primary className="@container/card flex flex-col gap-3">{children}</LayerCard.Primary>
    </LayerCard>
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

/** The boxes as a list beside the picture: class in the reader's language and its score, best first. */
function BoxList({ capture }: { capture: CaptureDetail }) {
  const t = useTranslations("captures");
  const nameOf = useClassName();
  const format = useFormatter();
  if (capture.width === null) {
    return <Quiet icon={<ScanIcon size={16} className="shrink-0" aria-hidden />}>{t("detectNotRunLong")}</Quiet>;
  }
  if (capture.boxes.length === 0) {
    return <Quiet icon={<ScanIcon size={16} className="shrink-0" aria-hidden />}>{t("boxesNone")}</Quiet>;
  }
  return (
    <Facts
      rows={capture.boxes.map((box, at) => [
        `${at + 1}. ${nameOf(box.name)}`,
        <span key={at} className="tabular-nums">
          {format.number(box.scorePermille / PERMILLE, { style: "percent" })}
        </span>,
      ])}
    />
  );
}

/** One capture of board C: the picture with its boxes, the sensors at the moment of the shot, its voice note when it has one (KEHOACH 10.12). */
function CaptureView() {
  const t = useTranslations("captures");
  const common = useTranslations("common");
  const format = useFormatter();
  const takenAt = useTakenAt();
  const { id } = useParams<{ id: string }>();
  const capture = useQuery({ queryKey: CAPTURE_KEYS.one(id), queryFn: () => api<CaptureDetail>(`/captures/${id}`) });
  const held = capture.data;
  const title = held ? (held.takenAt ? t("titleOf", { time: takenAt(held, "long") }) : t("titleUnknown")) : undefined;
  useCrumb(title ?? (isGone(capture.error) ? common("goneTitle") : undefined));

  if (capture.isError) {
    return (
      <>
        <PageHeader title={t("detailTitle")} />
        <Failed onRetry={() => void capture.refetch()} error={capture.error} />
      </>
    );
  }

  return (
    <>
      <PageHeader
        title={title ?? t("detailTitle")}
        description={held ? (held.device.name ?? held.device.deviceId) : undefined}
        meta={held ? <CapturePills row={held} /> : undefined}
      />

      <PageLayout
        aside={
          <AsideCard title={t("factsTitle")}>
            {held ? (
              <Facts
                rows={[
                  [
                    t("factBoard"),
                    <Link key="board" href={`/devices/${held.device.deviceId}`} className="text-kumo-link hover:underline">
                      {held.device.name ?? held.device.deviceId}
                    </Link>,
                  ],
                  [t("factMode"), t(`mode${held.mode}`)],
                  ...(held.entry
                    ? ([
                        [
                          t("factEntry"),
                          <Link key="entry" href={`/journal/${held.entry.id}`} className="text-kumo-link hover:underline">
                            {held.entry.name}
                          </Link>,
                        ],
                      ] as [string, ReactNode][])
                    : []),
                  [t("factTaken"), takenAt(held, "long")],
                  [t("factClock"), t(`clock${held.clock}`)],
                  [t("factReceived"), format.dateTime(new Date(held.receivedAt), { dateStyle: "medium", timeStyle: "medium" })],
                  [t("factLate"), held.late ? t("lateYes") : t("lateNo")],
                  [t("factDetect"), held.detectMs === null ? common("empty") : t("detectMs", { ms: held.detectMs })],
                  [t("factVision"), held.visionVersion ? <span key="vision" className="font-mono text-sm">{held.visionVersion}</span> : common("empty")],
                  [t("factName"), <span key="name" className="font-mono text-sm">{`B${held.boot}/${String(held.captureSeq).padStart(6, "0")}`}</span>],
                ]}
              />
            ) : (
              <div className="flex flex-col gap-3">
                {Array.from({ length: kFactRows }, (_, at) => (
                  <SkeletonLine key={at} minWidth={30} maxWidth={60} />
                ))}
              </div>
            )}
          </AsideCard>
        }
        extra={
          <AsideCard title={t("sensorsTitle")}>
            {!held ? (
              <SkeletonLine minWidth={40} maxWidth={80} />
            ) : held.sensors ? (
              <div className="@container/card">
                <SensorFacts sensors={held.sensors} />
              </div>
            ) : (
              <p className="m-0 text-pretty text-kumo-subtle">{t("sensorsNone")}</p>
            )}
          </AsideCard>
        }
      >
        {held ? (
          <div className="flex flex-col gap-6">
            <QualityBanner quality={held.quality} />
            <Section title={held.noteLink ? t("pictureNoteTitle") : t("pictureTitle")}>
              <CaptureShow capture={held}>
                <div className={cn("grid gap-5", held.noteLink ? "@xl/card:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]" : "@3xl/card:grid-cols-[minmax(0,1fr)_minmax(0,260px)]")}>
                  <div className="mx-auto w-full max-w-lg">
                    <CaptureStage room="[--room:23rem]" />
                  </div>
                  <div className="flex min-w-0 flex-col gap-5">
                    {held.noteLink || held.noteComing ? (
                      <div className="flex min-w-0 flex-col gap-2">
                        <span className="font-medium">
                          {t("noteHeading", { seconds: format.number(held.noteMs / MS_PER_S, { maximumFractionDigits: 1 }) })}
                        </span>
                        <NoteBlock capture={held} />
                        {held.noteDropped > 0 ? <p className="m-0 text-sm text-kumo-subtle">{t("noteDropped", { count: held.noteDropped })}</p> : null}
                      </div>
                    ) : null}
                    <div className="flex min-w-0 flex-col gap-2">
                      <span className="font-medium">{t("boxesTitle")}</span>
                      <BoxList capture={held} />
                    </div>
                  </div>
                </div>
              </CaptureShow>
            </Section>
          </div>
        ) : (
          <LayerCard>
            <LayerCard.Secondary>{t("pictureTitle")}</LayerCard.Secondary>
            <LayerCard.Primary>
              <div className="mx-auto w-full max-w-lg rounded-lg bg-kumo-tint" style={{ aspectRatio: "3 / 4" }} />
            </LayerCard.Primary>
          </LayerCard>
        )}
      </PageLayout>
    </>
  );
}

export default function CapturePage() {
  return (
    <Suspense>
      <CaptureView />
    </Suspense>
  );
}
