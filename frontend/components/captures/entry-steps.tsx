"use client";

import { Button } from "@cloudflare/kumo";
import { CameraIcon, CheckCircleIcon, MicrophoneIcon, SwapIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";

import { useActionWords } from "@/components/activities/shared";
import { api } from "@/lib/api";
import { cn } from "@/lib/cn";

import { PickActivity } from "./assign-activity";
import { mediaUrl, useClassName, type CaptureEntry, type CaptureRow, type EntryAction, type EntryShot } from "./shared";

function Step({ action }: { action: EntryAction }) {
  const t = useTranslations("journal");
  const words = useActionWords();
  const nameOf = useClassName();
  const Icon = action.kind === "PHOTO" ? CameraIcon : MicrophoneIcon;
  return (
    <li className="flex min-w-0 items-center gap-2">
      <Icon size={16} className="shrink-0 text-kumo-subtle" aria-hidden />
      <span className="min-w-0">{words({ kind: action.kind, objects: action.objects.map((name) => ({ name, label: nameOf(name) })) })}</span>
      {action.ok ? (
        <CheckCircleIcon size={16} weight="fill" className="shrink-0 text-kumo-success" aria-label={t("actionDone")} />
      ) : (
        <span className="inline-flex shrink-0 items-center gap-1 text-sm text-kumo-warning">
          <WarningCircleIcon size={16} weight="fill" aria-hidden />
          {t("actionMissing")}
        </span>
      )}
    </li>
  );
}

/** One try to look at: its picture small, with a mark when it fell short, or a microphone for a note. */
function Shot({ shot, label, shown, onPick }: { shot: EntryShot; label: string; shown: boolean; onPick: () => void }) {
  const Icon = shot.noteMs > 0 ? MicrophoneIcon : CameraIcon;
  return (
    <li>
      <button
        type="button"
        aria-pressed={shown}
        onClick={onPick}
        className={cn(
          "flex w-16 flex-col gap-1 rounded-lg p-1 text-center text-sm hover:bg-kumo-tint focus-visible:outline-2 focus-visible:outline-kumo-focus",
          shown && "bg-kumo-tint ring-2 ring-kumo-brand",
        )}
      >
        <span className="relative flex w-full items-center justify-center overflow-hidden rounded-md bg-kumo-tint" style={{ aspectRatio: "3 / 4" }}>
          {shot.imageLink ? (
            <img src={mediaUrl(shot.imageLink)} alt="" loading="lazy" decoding="async" className="absolute inset-0 h-full w-full object-cover" />
          ) : (
            <Icon size={20} className="text-kumo-subtle" aria-hidden />
          )}
          {shot.ok === false ? (
            <span className="absolute right-0.5 bottom-0.5 rounded-full bg-kumo-base">
              <WarningCircleIcon size={16} weight="fill" className="text-kumo-warning" aria-hidden />
            </span>
          ) : null}
        </span>
        <span className="truncate">{label}</span>
      </button>
    </li>
  );
}

/** What a guided entry went through, beside the capture that stands for it: each action done or missing, every try to look
 *  at, and the kind of work to put right when the board misheard it (KEHOACH 10.17). */
export function EntrySteps({ capture, entry, onPick }: { capture: CaptureRow; entry: CaptureEntry; onPick: (id: string) => void }) {
  const t = useTranslations("journal");
  const format = useFormatter();
  const [correcting, setCorrecting] = useState(false);
  const pictures = entry.shots.filter((one) => one.imageLink !== null || one.imageComing);
  const notes = entry.shots.filter((one) => one.noteMs > 0 && !pictures.includes(one));
  // One note plays with every picture; only several need picking apart.
  const shots = [...pictures, ...(notes.length > 1 ? notes : [])];
  return (
    <section className="flex min-w-0 flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="m-0 min-w-0 truncate text-sm font-semibold">{entry.name}</h3>
        <Button variant="secondary" size="sm" icon={SwapIcon} onClick={() => setCorrecting(true)}>
          {t("correct")}
        </Button>
      </div>
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {entry.actions.map((action, at) => (
          <Step key={at} action={action} />
        ))}
      </ul>
      {shots.length > 1 ? (
        <ul className="m-0 flex list-none flex-wrap gap-1 p-0" aria-label={t("tries")}>
          {shots.map((shot) => (
            <Shot
              key={shot.id}
              shot={shot}
              label={format.dateTime(new Date(shot.listedAt), { hour: "2-digit", minute: "2-digit" })}
              shown={shot.id === capture.id}
              onPick={() => onPick(shot.id)}
            />
          ))}
        </ul>
      ) : null}
      {correcting ? (
        <PickActivity
          title={t("correctTitle")}
          lead={t("correctLead", { name: entry.name })}
          action={t("correct")}
          seen={[...new Set(capture.boxes.map((box) => box.name))]}
          current={entry.activityId}
          send={async (activityId) => {
            const right = await api<{ name: string }>(`/journal/${entry.id}`, { method: "PATCH", json: { activityId } });
            return t("corrected", { name: right.name });
          }}
          onClose={() => setCorrecting(false)}
        />
      ) : null}
    </section>
  );
}
