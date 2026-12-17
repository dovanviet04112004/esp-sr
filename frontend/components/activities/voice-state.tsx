"use client";

import { Banner, Button, Input, LayerDialog } from "@cloudflare/kumo";
import { ArrowCounterClockwiseIcon, ArrowsClockwiseIcon, PauseIcon, PencilSimpleIcon, PlayIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useState } from "react";

import { mediaUrl } from "@/components/captures/shared";
import { ActionMenu, type RowAction } from "@/components/tables/data-table";
import { shownInline, useNotify } from "@/components/ui/notify";
import { StatePill } from "@/components/ui/pill";
import { api } from "@/lib/api";
import { cn } from "@/lib/cn";
import { useFault } from "@/lib/fault";

import { ACTIVITY_KEYS, spokenLine, type SpokenLine, type VoiceStanding } from "./shared";

// One clip sounds at a time, whichever line it belongs to.
let sounding: HTMLAudioElement | null = null;

/** Plays a line's clip, or stops it; a line nobody has spoken yet has none to play. */
export function VoicePlay({ voice, text }: { voice: VoiceStanding | undefined; text: string }) {
  const t = useTranslations("voices");
  const notify = useNotify();
  const [playing, setPlaying] = useState(false);
  const link = voice?.link ?? null;
  useEffect(() => () => sounding?.pause(), []);
  const play = () => {
    const mine = playing;
    sounding?.pause();
    if (mine || !link) {
      return;
    }
    const audio = new Audio(mediaUrl(link));
    audio.onpause = () => setPlaying(false);
    audio.onended = () => setPlaying(false);
    sounding = audio;
    setPlaying(true);
    audio.play().catch(() => {
      setPlaying(false);
      notify.failed(t("playFailed"));
    });
  };
  return (
    <Button
      variant="ghost"
      shape="square"
      size="sm"
      icon={playing ? <PauseIcon weight="fill" /> : <PlayIcon weight="fill" />}
      aria-label={t(playing ? "stop" : "play", { text })}
      disabled={!link}
      onClick={play}
    />
  );
}

/** Where a line's clip stands, said only while there is something to wait for or to mend. */
export function VoicePill({ voice }: { voice: VoiceStanding }) {
  const t = useTranslations("voices");
  const format = useFormatter();
  if (voice.state === "READY") {
    return <span className="shrink-0 text-sm text-kumo-subtle tabular-nums">{t("seconds", { seconds: format.number(voice.seconds ?? 0, { maximumFractionDigits: 1 }) })}</span>;
  }
  return <StatePill tone={voice.state === "FAILED" ? "bad" : "waiting"}>{t(`state_${voice.state}`)}</StatePill>;
}

/** Why no reading of a line passed, in words; the container's reason is a code, with what was heard after it. */
function useReason(): (error: string) => string {
  const t = useTranslations("voices");
  return (error) => {
    const [code, ...heard] = error.split(":");
    return code === "MISHEARD" && heard.length > 0 ? t("misheard", { heard: heard.join(":").trim() }) : t("unfit");
  };
}

/** One line boards speak, where it stands, and what can be done with it: hear it, reword it, have it read anew, or give it
 *  back to the contract's words (KEHOACH 10.17). */
export function VoiceLine({
  label,
  line,
  own,
  save,
  className,
}: {
  label: string;
  line: SpokenLine;
  /** Somebody worded it, so it can go back to the words it was born with. */
  own: boolean;
  /** Sends the new words, or null for the original ones. */
  save: (text: string | null) => Promise<unknown>;
  className?: string;
}) {
  const t = useTranslations("voices");
  const cache = useQueryClient();
  const notify = useNotify();
  const reason = useReason();
  const [wording, setWording] = useState(false);
  const reread = () => {
    void cache.invalidateQueries({ queryKey: ACTIVITY_KEYS.all });
    void cache.invalidateQueries({ queryKey: ["command-sets"] });
  };
  const again = useMutation({
    mutationFn: () => api<VoiceStanding>(`/voices/${line.voice.id ?? ""}/again`, { method: "POST" }),
    onSuccess: () => {
      reread();
      notify.done(t("againDone"), t("againHint"));
    },
    onError: notify.failed,
  });
  const back = useMutation({
    mutationFn: () => save(null),
    onSuccess: () => {
      reread();
      notify.done(t("backDone"));
    },
    onError: notify.failed,
  });
  const settled = line.voice.state === "READY" || line.voice.state === "FAILED";
  const actions: RowAction[] = [
    { key: "word", label: t("reword"), icon: PencilSimpleIcon, onSelect: () => setWording(true) },
    ...(line.voice.id && settled ? [{ key: "again", label: t("again"), icon: ArrowsClockwiseIcon, onSelect: () => again.mutate() }] : []),
    ...(own ? [{ key: "back", label: t("back"), icon: ArrowCounterClockwiseIcon, onSelect: () => back.mutate() }] : []),
  ];
  return (
    <li className={cn("flex items-center gap-2 border-b border-kumo-hairline py-2 last:border-0", className)}>
      <VoicePlay voice={line.voice} text={line.text} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-sm text-kumo-subtle">
          {label}
          {own ? ` · ${t("own")}` : ""}
        </span>
        <span className="text-pretty">{line.text}</span>
        {line.voice.state === "FAILED" ? <span className="text-sm text-pretty text-kumo-danger">{reason(line.voice.error ?? "")}</span> : null}
      </span>
      <VoicePill voice={line.voice} />
      <ActionMenu label={t("actionsOf", { label })} actions={actions} />
      {wording ? <Reword label={label} text={line.text} save={save} onClose={() => setWording(false)} onDone={reread} /> : null}
    </li>
  );
}

function Reword({ label, text, save, onClose, onDone }: { label: string; text: string; save: (text: string) => Promise<unknown>; onClose: () => void; onDone: () => void }) {
  const t = useTranslations("voices");
  const common = useTranslations("common");
  const notify = useNotify();
  const faultOf = useFault();
  const [typed, setTyped] = useState(text);
  const becomes = spokenLine(typed);
  const send = useMutation({
    mutationFn: () => save(typed),
    onSuccess: () => {
      onDone();
      notify.done(t("reworded"), t("rewordedHint"));
      onClose();
    },
    onError: shownInline,
  });
  return (
    <LayerDialog.Root open onOpenChange={(open) => (open ? null : onClose())} dismissDisabled={send.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("rewordTitle")}</LayerDialog.Title>
        <LayerDialog.Description>{label}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            <Input label={t("words")} description={becomes !== typed.trim() && becomes !== "" ? t("becomes", { text: becomes }) : t("wordsHint")} value={typed} onChange={(event) => setTyped(event.target.value)} />
            {send.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(send.error)} /> : null}
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary loading={send.isPending} disabled={becomes === "" || becomes === text} onClick={() => send.mutate()}>
            {t("save")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}
