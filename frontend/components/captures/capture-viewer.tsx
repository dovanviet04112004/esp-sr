"use client";

import { Button, LayerDialog, Switch } from "@cloudflare/kumo";
import { CaretLeftIcon, CaretRightIcon, ScanIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useState } from "react";

import { SensorFacts } from "@/components/devices/device-cards";
import { Facts } from "@/components/ui/page";
import { Link, useRouter } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { CAPTURE_KEYS } from "@/lib/socket";

import { BoxedPicture } from "./box-overlay";
import { mediaUrl, PERMILLE, useClassName, useTakenAt, type CaptureDetail, type CaptureRow } from "./shared";

const MS_PER_S = 1000;

function Part({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h3 className="m-0 text-sm font-semibold">{title}</h3>
      {children}
    </section>
  );
}

/** One capture over its list (owner 04/12): the picture, its boxes, the note and the sensors, and ‹ › or the arrow keys
 *  through the filtered set, so looking through many never leaves the list (KEHOACH 10.12). */
export function CaptureViewer({
  id,
  row,
  at,
  total,
  onPrevious,
  onNext,
  onClose,
}: {
  id: string;
  row?: CaptureRow;
  at?: number;
  total?: number;
  onPrevious?: () => void;
  onNext?: () => void;
  onClose: () => void;
}) {
  const t = useTranslations("captures");
  const common = useTranslations("common");
  const format = useFormatter();
  const takenAt = useTakenAt();
  const nameOf = useClassName();
  const router = useRouter();
  const [boxes, setBoxes] = useState(true);
  const detail = useQuery({ queryKey: CAPTURE_KEYS.one(id), queryFn: () => api<CaptureDetail>(`/captures/${id}`) });
  const held = detail.data;
  const shown = held ?? row;

  useEffect(() => {
    function onKey(event: KeyboardEvent): void {
      if (event.target instanceof HTMLElement && event.target.closest("input, textarea, audio, [role=switch]")) {
        return;
      }
      if (event.key === "ArrowLeft" && onPrevious) {
        event.preventDefault();
        onPrevious();
      } else if (event.key === "ArrowRight" && onNext) {
        event.preventDefault();
        onNext();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onPrevious, onNext]);

  if (!shown) {
    return (
      <LayerDialog.Root open onOpenChange={(open) => (open ? null : onClose())}>
        <LayerDialog.Content size="xl" closeLabel={common("close")}>
          <LayerDialog.Title>{t("detailTitle")}</LayerDialog.Title>
          <LayerDialog.Description>{detail.isError ? t("viewerMissing") : t("viewerLoading")}</LayerDialog.Description>
          <LayerDialog.Body>
            <div className="mx-auto w-full max-w-xs rounded-lg bg-kumo-tint" style={{ aspectRatio: "3 / 4" }} />
          </LayerDialog.Body>
          <LayerDialog.Actions dismissLabel={common("close")}>
            <LayerDialog.Actions.Primary onClick={() => router.push(`/captures/${id}`)}>{t("viewerOpenPage")}</LayerDialog.Actions.Primary>
          </LayerDialog.Actions>
        </LayerDialog.Content>
      </LayerDialog.Root>
    );
  }

  return (
    <LayerDialog.Root open onOpenChange={(open) => (open ? null : onClose())}>
      <LayerDialog.Content size="xl" closeLabel={common("close")}>
        <LayerDialog.Title>{takenAt(shown, "long")}</LayerDialog.Title>
        <LayerDialog.Description>
          {`${shown.device.name ?? shown.device.deviceId} · ${t(`mode${shown.mode}`)}`}
        </LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            <div className="flex items-center justify-between gap-2">
              <Button variant="secondary" size="sm" icon={<CaretLeftIcon />} disabled={!onPrevious} onClick={onPrevious}>
                {t("viewerNewer")}
              </Button>
              <span className="text-sm text-kumo-subtle tabular-nums">{at && total ? t("viewerAt", { at, total }) : null}</span>
              <Button variant="secondary" size="sm" disabled={!onNext} onClick={onNext}>
                {t("viewerOlder")}
                <CaretRightIcon aria-hidden />
              </Button>
            </div>
            <div className="grid gap-5 sm:grid-cols-[minmax(0,300px)_minmax(0,1fr)]">
              <div className="flex min-w-0 flex-col gap-2">
                <BoxedPicture capture={shown} boxes={boxes} />
                {shown.boxes.length > 0 ? <Switch size="sm" label={t("showBoxes")} checked={boxes} onCheckedChange={setBoxes} /> : null}
              </div>
              <div className="flex min-w-0 flex-col gap-5">
                <Facts
                  rows={[
                    [
                      t("factBoard"),
                      <Link key="board" href={`/devices/${shown.device.deviceId}`} className="text-kumo-link hover:underline">
                        {shown.device.name ?? shown.device.deviceId}
                      </Link>,
                    ],
                    [t("factMode"), t(`mode${shown.mode}`)],
                    [t("factTaken"), takenAt(shown, "long")],
                    [t("factLate"), shown.late ? t("lateYes") : t("lateNo")],
                  ]}
                />
                <Part title={t("boxesTitle")}>
                  {shown.width === null ? (
                    <p className="m-0 flex items-center gap-2 text-kumo-subtle">
                      <ScanIcon size={16} aria-hidden />
                      {t("detectNotRunLong")}
                    </p>
                  ) : shown.boxes.length === 0 ? (
                    <p className="m-0 flex items-center gap-2 text-kumo-subtle">
                      <ScanIcon size={16} aria-hidden />
                      {t("boxesNone")}
                    </p>
                  ) : (
                    <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">
                      {shown.boxes.map((box, index) => (
                        <li key={index} className="rounded-md bg-kumo-tint px-2 py-0.5 text-sm">
                          {nameOf(box.name)}{" "}
                          <span className="text-kumo-subtle tabular-nums">{format.number(box.scorePermille / PERMILLE, { style: "percent" })}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </Part>
                {shown.noteLink ? (
                  <Part title={t("noteTitle")}>
                    <audio controls preload="metadata" src={mediaUrl(shown.noteLink)} className="w-full" aria-label={t("noteListen")} />
                    <p className="m-0 text-sm text-kumo-subtle tabular-nums">
                      {t("noteLength", { seconds: format.number(shown.noteMs / MS_PER_S, { maximumFractionDigits: 1 }) })}
                    </p>
                    {shown.noteText ? <p className="m-0 text-pretty">{shown.noteText}</p> : <p className="m-0 text-kumo-subtle">{t("noteTextNone")}</p>}
                  </Part>
                ) : null}
                <Part title={t("sensorsTitle")}>
                  {held?.sensors ? (
                    <div className="@container/card">
                      <SensorFacts sensors={held.sensors} />
                    </div>
                  ) : (
                    <p className="m-0 text-kumo-subtle">{held ? t("sensorsNone") : t("viewerLoading")}</p>
                  )}
                </Part>
              </div>
            </div>
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("close")}>
          <LayerDialog.Actions.Primary onClick={() => router.push(`/captures/${id}`)}>{t("viewerOpenPage")}</LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}
