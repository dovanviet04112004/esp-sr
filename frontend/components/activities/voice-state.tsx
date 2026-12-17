"use client";

import { Banner, Button, Checkbox, Input, LayerDialog } from "@cloudflare/kumo";
import { PauseIcon, PlayIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useState } from "react";

import { mediaUrl } from "@/components/captures/shared";
import { shownInline, useNotify } from "@/components/ui/notify";
import { StatePill } from "@/components/ui/pill";
import { useFault } from "@/lib/fault";

import { ACTIVITY_KEYS, spokenLine, type VoiceStanding } from "./shared";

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
export function useReason(): (error: string) => string {
  const t = useTranslations("voices");
  return (error) => {
    const [code, ...heard] = error.split(":");
    const words = heard.join(":").trim();
    return code === "MISHEARD" && words !== "" ? t("misheard", { heard: words }) : t("unfit");
  };
}

/** One place that speaks a line: its name there, and how that place is given other words, or its own back with null. */
export interface LineUse {
  key: string;
  label: string;
  place: string;
  own: boolean;
  save: (text: string | null) => Promise<unknown>;
}

/** Other words for a line. A line said in several places is changed in those ticked, all of them to begin with. */
export function Reword({ text, uses, onClose }: { text: string; uses: LineUse[]; onClose: () => void }) {
  const t = useTranslations("voices");
  const common = useTranslations("common");
  const cache = useQueryClient();
  const notify = useNotify();
  const faultOf = useFault();
  const [typed, setTyped] = useState(text);
  const [picked, setPicked] = useState(() => uses.map((one) => one.key));
  const becomes = spokenLine(typed);
  const send = useMutation({
    mutationFn: async () => {
      for (const one of uses.filter((use) => picked.includes(use.key))) {
        await one.save(typed);
      }
    },
    onSettled: () => {
      void cache.invalidateQueries({ queryKey: ACTIVITY_KEYS.all });
      void cache.invalidateQueries({ queryKey: ["command-sets"] });
    },
    onSuccess: () => {
      notify.done(t("reworded"), t("rewordedHint"));
      onClose();
    },
    onError: shownInline,
  });
  return (
    <LayerDialog.Root open onOpenChange={(open) => (open ? null : onClose())} dismissDisabled={send.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("rewordTitle")}</LayerDialog.Title>
        {uses.length === 1 ? <LayerDialog.Description>{`${uses[0]?.place ?? ""} · ${uses[0]?.label ?? ""}`}</LayerDialog.Description> : null}
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            <Input label={t("words")} description={becomes !== typed.trim() && becomes !== "" ? t("becomes", { text: becomes }) : t("wordsHint")} value={typed} onChange={(event) => setTyped(event.target.value)} />
            {uses.length > 1 ? (
              <Checkbox.Group legend={t("rewordWhere")} value={picked} onValueChange={setPicked}>
                {uses.map((one) => (
                  <Checkbox.Item key={one.key} value={one.key} label={`${one.place} · ${one.label}`} />
                ))}
              </Checkbox.Group>
            ) : null}
            {send.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(send.error)} /> : null}
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary loading={send.isPending} disabled={becomes === "" || becomes === text || picked.length === 0} onClick={() => send.mutate()}>
            {t("save")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}
