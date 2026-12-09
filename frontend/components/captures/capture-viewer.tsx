"use client";

import { Button, cn, LayerDialog, Switch } from "@cloudflare/kumo";
import { CaretLeftIcon, CaretRightIcon, ScanIcon } from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useState } from "react";

import { SensorFacts } from "@/components/devices/device-cards";
import { StatePill } from "@/components/ui/pill";
import { Link, useRouter } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { useSession } from "@/lib/auth";
import { CAPTURE_KEYS } from "@/lib/socket";

import { TranscriptEditor, TranscriptPlayer } from "@/components/recording/transcript";

import { BoxedPicture } from "./box-overlay";
import { mediaUrl, PERMILLE, QualityBanner, useClassName, useTakenAt, type CaptureDetail, type CaptureRow } from "./shared";

const MS_PER_S = 1000;
const kNoteShortChars = 240;

function Part({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h3 className="m-0 text-sm font-semibold">{title}</h3>
      {children}
    </section>
  );
}

interface ClassGroup {
  name: string;
  count: number;
  best: number;
}

/** The boxes as one entry a class, how many and the best score, best first: three chairs read as ghế ×3. */
export function groupsOf(boxes: CaptureRow["boxes"]): ClassGroup[] {
  const groups = new Map<string, ClassGroup>();
  for (const box of boxes) {
    const held = groups.get(box.name);
    if (held) {
      held.count += 1;
      held.best = Math.max(held.best, box.scorePermille);
    } else {
      groups.set(box.name, { name: box.name, count: 1, best: box.scorePermille });
    }
  }
  return [...groups.values()].sort((left, right) => right.best - left.best);
}

/** A voice note: a slim player, then its words in a box that scrolls past a few lines, so 30 s of speech stays tidy;
 *  staff correct the words there (KEHOACH 10.8). */
export function NoteBlock({
  capture,
}: {
  capture: Pick<CaptureRow, "id" | "noteLink" | "noteText"> & { transcript?: CaptureDetail["transcript"] };
}) {
  const t = useTranslations("captures");
  const cache = useQueryClient();
  const { user } = useSession();
  const [whole, setWhole] = useState(false);
  const text = capture.noteText?.trim() ?? "";
  const long = text.length > kNoteShortChars;
  if (capture.noteLink && capture.transcript?.segments.length) {
    const editor =
      user && user.role !== "USER" ? (
        <TranscriptEditor
          transcript={capture.transcript}
          path={`/captures/${capture.id}/transcript`}
          onSaved={() => void cache.invalidateQueries({ queryKey: CAPTURE_KEYS.all })}
        />
      ) : undefined;
    return <TranscriptPlayer src={mediaUrl(capture.noteLink)} transcript={capture.transcript} label={t("noteListen")} action={editor} />;
  }
  return (
    <div className="flex flex-col gap-2">
      {capture.noteLink ? (
        <audio controls preload="metadata" src={mediaUrl(capture.noteLink)} className="h-10 w-full" aria-label={t("noteListen")} />
      ) : null}
      {text ? (
        <div className="flex flex-col items-start gap-1">
          <p
            className={cn(
              "m-0 w-full rounded-lg bg-kumo-tint px-3 py-2 leading-relaxed whitespace-pre-line text-pretty",
              long && !whole && "max-h-32 overflow-y-auto",
            )}
          >
            {text}
          </p>
          {long ? (
            <Button variant="ghost" size="sm" onClick={() => setWhole(!whole)}>
              {whole ? t("noteFold") : t("noteWhole")}
            </Button>
          ) : null}
        </div>
      ) : (
        <p className="m-0 text-sm text-kumo-subtle">{capture.transcript ? t("noteTextNone") : t("noteTextPending")}</p>
      )}
    </div>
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
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Link href={`/devices/${shown.device.deviceId}`} className="text-kumo-link hover:underline">
              {shown.device.name ?? shown.device.deviceId}
            </Link>
            <span aria-hidden>·</span>
            <span>{t(`mode${shown.mode}`)}</span>
            {shown.late ? <StatePill tone="idle">{t("late")}</StatePill> : null}
            {shown.visionVersion ? (
              <>
                <span aria-hidden>·</span>
                <span>{t("visionOf", { version: shown.visionVersion })}</span>
              </>
            ) : null}
          </span>
        </LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            <div className="grid gap-5 sm:grid-cols-[minmax(0,300px)_minmax(0,1fr)]">
              <div className="flex min-w-0 flex-col gap-2">
                <div className="relative">
                  <BoxedPicture capture={shown} boxes={boxes} />
                  {onPrevious ? (
                    <Button
                      variant="secondary"
                      shape="circle"
                      size="lg"
                      icon={<CaretLeftIcon weight="bold" />}
                      aria-label={t("viewerNewer")}
                      title={t("viewerNewer")}
                      onClick={onPrevious}
                      className="absolute top-1/2 left-2 -translate-y-1/2 shadow-md"
                    />
                  ) : null}
                  {onNext ? (
                    <Button
                      variant="secondary"
                      shape="circle"
                      size="lg"
                      icon={<CaretRightIcon weight="bold" />}
                      aria-label={t("viewerOlder")}
                      title={t("viewerOlder")}
                      onClick={onNext}
                      className="absolute top-1/2 right-2 -translate-y-1/2 shadow-md"
                    />
                  ) : null}
                </div>
                <div className="flex items-center justify-between gap-2">
                  {shown.boxes.length > 0 ? <Switch size="sm" label={t("showBoxes")} checked={boxes} onCheckedChange={setBoxes} /> : <span />}
                  {at && total ? <span className="text-sm text-kumo-subtle tabular-nums">{t("viewerAt", { at, total })}</span> : null}
                </div>
              </div>
              <div className="flex min-w-0 flex-col gap-5">
                <QualityBanner quality={shown.quality} />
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
                      {groupsOf(shown.boxes).map((group) => (
                        <li key={group.name} className="rounded-md bg-kumo-tint px-2 py-0.5 text-sm">
                          {nameOf(group.name)}
                          {group.count > 1 ? <span className="tabular-nums">{` ×${group.count}`}</span> : null}{" "}
                          <span className="text-kumo-subtle tabular-nums">{format.number(group.best / PERMILLE, { style: "percent" })}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </Part>
                {shown.noteLink ? (
                  <Part title={t("noteHeading", { seconds: format.number(shown.noteMs / MS_PER_S, { maximumFractionDigits: 1 }) })}>
                    <NoteBlock capture={shown} />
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
