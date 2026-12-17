"use client";

import { CameraIcon, CheckCircleIcon, MicrophoneIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useFormatter, useTranslations } from "next-intl";

import { useActionWords } from "@/components/activities/shared";
import { BoxedPicture } from "@/components/captures/box-overlay";
import { StatePill, type Tone } from "@/components/ui/pill";
import { Link } from "@/i18n/navigation";

import { standingOf, type Entry, type EntryAction } from "./shared";

const TONE: Record<ReturnType<typeof standingOf>, Tone> = { LIVE: "idle", WHOLE: "good", SHORT: "waiting" };

export function EntryPill({ entry }: { entry: Entry }) {
  const t = useTranslations("journal");
  const standing = standingOf(entry);
  const how = standing === "SHORT" && (entry.state === "STOPPED" || entry.state === "TIMEOUT") ? entry.state : standing;
  return <StatePill tone={TONE[standing]}>{t(`standing_${how}`)}</StatePill>;
}

/** An action as one line: what it was, and a mark for done or still missing. */
export function ActionLine({ action }: { action: EntryAction }) {
  const t = useTranslations("journal");
  const words = useActionWords();
  const Icon = action.kind === "PHOTO" ? CameraIcon : MicrophoneIcon;
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-sm">
      <Icon size={16} className="shrink-0 text-kumo-subtle" aria-hidden />
      <span className="min-w-0 flex-1 truncate">{words(action)}</span>
      {action.ok ? (
        <CheckCircleIcon size={16} weight="fill" className="shrink-0 text-kumo-success" aria-label={t("actionDone")} />
      ) : (
        <WarningCircleIcon size={16} weight="fill" className="shrink-0 text-kumo-warning" aria-label={t("actionMissing")} />
      )}
    </span>
  );
}

/** One piece of work in the list: its name and time, the pictures that answered it, the words of its notes, and what is
 *  still missing (KEHOACH 10.17). */
export function EntryCard({ entry }: { entry: Entry }) {
  const t = useTranslations("journal");
  const format = useFormatter();
  const held = new Map(entry.captures.map((one) => [one.id, one]));
  const pictures = entry.actions.flatMap((action) => {
    const capture = action.kind === "PHOTO" && action.captureId ? held.get(action.captureId) : undefined;
    return capture ? [capture] : [];
  });
  const words = entry.captures.map((one) => one.noteText?.trim()).filter(Boolean).join(" ");
  const heard = entry.captures.some((one) => one.noteMs > 0);
  return (
    <Link
      href={`/journal/${entry.id}`}
      className="flex h-full flex-col gap-3 rounded-lg border border-kumo-line bg-kumo-base p-3 hover:bg-kumo-tint focus-visible:outline-2 focus-visible:outline-kumo-focus"
    >
      <span className="flex min-w-0 flex-col gap-1">
        <span className="flex min-w-0 items-start justify-between gap-2">
          <span className="min-w-0 truncate font-semibold">{entry.name}</span>
          <EntryPill entry={entry} />
        </span>
        <span className="truncate text-sm text-kumo-subtle">
          {[format.dateTime(new Date(entry.startedAt), { hour: "2-digit", minute: "2-digit" }), entry.device.name ?? entry.device.deviceId].join(" · ")}
        </span>
      </span>
      {pictures.length > 0 ? (
        <span className={pictures.length === 1 ? "grid grid-cols-1" : "grid grid-cols-2 gap-2"}>
          {pictures.map((capture) => (
            <BoxedPicture key={capture.id} capture={capture} labels={false} />
          ))}
        </span>
      ) : null}
      {words ? <span className="line-clamp-3 text-pretty">{words}</span> : heard ? <span className="text-sm text-kumo-subtle">{t("noteWaiting")}</span> : null}
      <span className="mt-auto flex flex-col gap-1 border-t border-kumo-hairline pt-2">
        {entry.actions.map((action, at) => (
          <ActionLine key={at} action={action} />
        ))}
      </span>
    </Link>
  );
}
