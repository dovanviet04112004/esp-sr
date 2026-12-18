"use client";

import { KumoPortalProvider, LayerDialog, Switch } from "@cloudflare/kumo";
import { ArrowsOutIcon, ScanIcon, UserIcon } from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import { createContext, useContext, useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { SensorFacts } from "@/components/devices/device-cards";
import { PlayerBar, RecordingPlayer } from "@/components/recording/player";
import { Caption, CueList } from "@/components/recording/subtitles";
import { TranscriptEditor } from "@/components/recording/transcript";
import { StatePill } from "@/components/ui/pill";
import { Link, useRouter } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { useSession } from "@/lib/auth";
import { cn } from "@/lib/cn";
import { CAPTURE_KEYS } from "@/lib/socket";
import { useUrlLayer } from "@/lib/url-state";

import { BoxedPicture } from "./box-overlay";
import { EntrySteps } from "./entry-steps";
import { PictureZoom, StepButtons, type PictureControls } from "./picture-zoom";
import { mediaUrl, PERMILLE, QualityBanner, useClassName, useTakenAt, type CaptureDetail, type CaptureRow } from "./shared";

const MS_PER_S = 1000;
// Board C's frame, for a picture whose size the record does not carry.
const kUprightShare = 3 / 4;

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

type Noted = Pick<CaptureRow, "id" | "boot" | "captureSeq" | "takenAt" | "noteLink" | "noteComing" | "noteMs" | "noteText" | "noteSpeaker" | "noteId"> & {
  transcript?: CaptureDetail["transcript"];
};

/** Who spoke a note, as the server names them among its board's people (KEHOACH 10.18); nothing until it is scored. */
export function NoteSpeakerLine({ speaker }: { speaker: CaptureRow["noteSpeaker"] }) {
  const t = useTranslations("captures");
  if (!speaker) {
    return null;
  }
  return (
    <p className="m-0 flex items-center gap-1.5 text-sm">
      <UserIcon size={16} className="shrink-0 text-kumo-subtle" />
      {speaker.code ? t("noteSpeaker", { name: speaker.name ?? speaker.code }) : <span className="text-kumo-subtle">{t("noteSpeakerUnknown")}</span>}
    </p>
  );
}

/** What a note's files are called: when it was said, or its name on the board's card when the board knew no time. */
function fileNameOf(capture: Noted): string {
  const when = capture.takenAt ? new Date(capture.takenAt) : null;
  const two = (value: number) => String(value).padStart(2, "0");
  return when
    ? `ghi-chu-${when.getFullYear()}-${two(when.getMonth() + 1)}-${two(when.getDate())}-${two(when.getHours())}${two(when.getMinutes())}`
    : `ghi-chu-B${capture.boot}-${String(capture.captureSeq).padStart(6, "0")}`;
}

/** Holds the sound of a capture's voice note for what shows it: the caption on the picture, the bar under it and the cue
 *  list, wherever on the page each stands. A capture without a note is its children alone. */
export function NotePlayer({ capture, children }: { capture: Noted; children: ReactNode }) {
  return capture.noteLink ? (
    <RecordingPlayer key={capture.noteId} src={mediaUrl(capture.noteLink)} transcript={capture.transcript ?? null} lengthMs={capture.noteMs} fileName={fileNameOf(capture)}>
      {children}
    </RecordingPlayer>
  ) : (
    children
  );
}

const ShowContext = createContext<(PictureControls & { onZoom: () => void }) | null>(null);

/** One capture and what it is looked at and heard with, over the list as on its own page (KEHOACH 10.12): around the children
 *  its sound, and over them its picture full screen. Its boxes are shown or hidden in both at once, and a note plays on. */
export function CaptureShow({ children, ...show }: Omit<PictureControls, "boxes" | "onBoxes" | "capture"> & { capture: CaptureRow & Noted; children: ReactNode }) {
  const t = useTranslations("captures");
  const [boxes, setBoxes] = useState(true);
  const [zoomed, zoom, unzoom] = useUrlLayer("zoom");
  const [caption, setCaption] = useState<HTMLElement | null>(null);
  const [bar, setBar] = useState<HTMLElement | null>(null);
  const controls = { ...show, boxes, onBoxes: setBoxes };
  return (
    <ShowContext.Provider value={{ ...controls, onZoom: () => zoom("1") }}>
      <NotePlayer capture={show.capture}>
        {children}
        {show.capture.noteLink && caption ? createPortal(<Caption />, caption) : null}
        {show.capture.noteLink && bar
          ? createPortal(
              // Its menus open on the same dark ground.
              <KumoPortalProvider container={bar.closest<HTMLElement>("[data-mode]")}>
                <PlayerBar label={t("noteListen")} />
              </KumoPortalProvider>,
              bar,
            )
          : null}
      </NotePlayer>
      <PictureZoom {...controls} open={zoomed !== ""} onClose={unzoom} onCaption={setCaption} onBar={setBar} />
    </ShowContext.Provider>
  );
}

/** The shown capture's picture and what works it: a press enlarges it, ‹ › walk the set, a voice note plays under it with
 *  its caption on it, and the switch hides the boxes. With a note the picture is no taller than leaves the bar on screen:
 *  room is the height everything else there takes. */
export function CaptureStage({ room }: { room: string }) {
  const t = useTranslations("captures");
  const show = useContext(ShowContext);
  if (!show) {
    throw new Error("outside a CaptureShow");
  }
  const { capture, boxes, onBoxes, onZoom, at, total, onPrevious, onNext } = show;
  const noted = capture.noteLink !== null;
  const share = capture.width && capture.height ? capture.width / capture.height : kUprightShare;
  return (
    <div
      className={cn("flex w-full flex-col gap-2", noted && "mx-auto max-w-[max(21rem,var(--stage))]", room)}
      style={{ "--stage": `max(14rem, calc((100svh - var(--room)) * ${share}))` } as CSSProperties}
    >
      <div className={cn("relative w-full", noted && "mx-auto max-w-(--stage)")}>
        <BoxedPicture key={capture.id} capture={capture} boxes={boxes}>
          {noted ? <Caption /> : null}
        </BoxedPicture>
        {capture.imageLink ? (
          <button
            type="button"
            aria-label={t("zoomOpen")}
            onClick={onZoom}
            className="group absolute inset-0 cursor-zoom-in rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-kumo-focus"
          >
            <span
              title={t("zoomOpen")}
              className="motion-press absolute top-2 right-2 flex size-9 items-center justify-center rounded-full bg-kumo-base text-kumo-default shadow-md ring ring-kumo-line group-hover:bg-kumo-tint pointer-coarse:size-11"
            >
              <ArrowsOutIcon size={18} aria-hidden />
            </span>
          </button>
        ) : null}
        <StepButtons onPrevious={onPrevious} onNext={onNext} />
      </div>
      {noted ? <PlayerBar label={t("noteListen")} /> : null}
      <div className="flex items-center justify-between gap-2 empty:hidden">
        {capture.imageLink && capture.boxes.length > 0 ? <Switch size="sm" label={t("showBoxes")} checked={boxes} onCheckedChange={onBoxes} /> : null}
        {at && total ? <span className="ms-auto text-sm text-kumo-subtle tabular-nums">{t("viewerAt", { at, total })}</span> : null}
      </div>
    </div>
  );
}

/** The words of a voice note under its NotePlayer: its cues as a list that follows the sound, which staff correct
 *  (KEHOACH 10.8); or why there are none yet. */
export function NoteBlock({ capture }: { capture: Noted }) {
  const t = useTranslations("captures");
  const player = useTranslations("player");
  const cache = useQueryClient();
  const { user } = useSession();
  const { transcript } = capture;
  if (transcript?.segments.length) {
    return (
      <>
        <NoteSpeakerLine speaker={capture.noteSpeaker} />
        <CueList
        note={player(`source_${transcript.source}`)}
        action={
          user && user.role !== "USER" ? (
            <TranscriptEditor
              transcript={transcript}
              path={`/captures/${capture.noteId}/transcript`}
              onSaved={() => void cache.invalidateQueries({ queryKey: CAPTURE_KEYS.all })}
            />
          ) : null
        }
        />
      </>
    );
  }
  const text = capture.noteText?.trim();
  return (
    <>
      <NoteSpeakerLine speaker={capture.noteSpeaker} />
      {text && !transcript ? (
        <p className="m-0 max-h-60 overflow-y-auto rounded-lg bg-kumo-tint px-3 py-2 leading-relaxed text-pretty">{text}</p>
      ) : (
        <p className="m-0 text-sm text-kumo-subtle">{capture.noteComing ? t("noteComing") : transcript ? t("noteTextNone") : t("noteTextPending")}</p>
      )}
    </>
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
  // Another try of the same entry, looked at without leaving its place in the list.
  const [picked, setPicked] = useState<{ of: string; id: string } | null>(null);
  const onStage = picked?.of === id ? picked.id : id;
  const detail = useQuery({
    queryKey: CAPTURE_KEYS.one(onStage),
    queryFn: () => api<CaptureDetail>(`/captures/${onStage}`),
    placeholderData: (before) => (before?.entry?.shots.some((one) => one.id === onStage) ? before : undefined),
  });
  const held = detail.data;
  const shown = held ?? row;

  useEffect(() => {
    function onKey(event: KeyboardEvent): void {
      if (event.defaultPrevented || event.shiftKey || (event.target instanceof HTMLElement && event.target.closest("input, textarea, audio, [role=switch]"))) {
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
            <LayerDialog.Actions.Primary onClick={() => router.push(`/captures/${onStage}`)}>{t("viewerOpenPage")}</LayerDialog.Actions.Primary>
          </LayerDialog.Actions>
        </LayerDialog.Content>
      </LayerDialog.Root>
    );
  }

  const note = shown.noteLink || shown.noteComing ? (
    <Part title={t("noteHeading", { seconds: format.number(shown.noteMs / MS_PER_S, { maximumFractionDigits: 1 }) })}>
      <NoteBlock capture={shown} />
    </Part>
  ) : null;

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
            <span>{shown.entry?.name ?? t(`mode${shown.mode}`)}</span>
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
          <CaptureShow capture={shown} at={at} total={total} onPrevious={onPrevious} onNext={onNext}>
            <div className={cn("grid gap-5", shown.noteLink ? "sm:grid-cols-[minmax(0,372px)_minmax(0,1fr)]" : "sm:grid-cols-[minmax(0,300px)_minmax(0,1fr)]")}>
              <div className="min-w-0">
                <CaptureStage room="[--room:27.25rem] sm:[--room:25rem]" />
              </div>
              <div className="flex min-w-0 flex-col gap-5">
                {shown.entry?.guided ? <EntrySteps capture={shown} entry={shown.entry} onPick={(next) => setPicked({ of: id, id: next })} /> : null}
                {note}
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
          </CaptureShow>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("close")}>
          <LayerDialog.Actions.Primary onClick={() => router.push(`/captures/${onStage}`)}>{t("viewerOpenPage")}</LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}
