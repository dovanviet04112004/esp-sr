"use client";

import { Banner, Button, cn, InputArea, LayerDialog } from "@cloudflare/kumo";
import { PencilSimpleIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useMutation } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { useNotify } from "@/components/ui/notify";
import { api } from "@/lib/api";
import { useFault } from "@/lib/fault";
import type { TranscriptPayload } from "@/lib/generated/transcript";

const MS_PER_S = 1000;
const S_PER_MIN = 60;
// More lines than this scroll inside the box until Xem hết opens them all.
const kLinesShown = 4;
// A line being corrected grows to this many rows, then scrolls.
const kEditRowsMax = 4;

function clock(ms: number): string {
  const s = Math.floor(ms / MS_PER_S);
  return `${Math.floor(s / S_PER_MIN)}:${String(s % S_PER_MIN).padStart(2, "0")}`;
}

/** A recording with its words as subtitles (KEHOACH 10.8): the line playing lights up and its box follows it, the word
 *  playing stands out, and a line pressed plays from its start; action sits beside the source, as Sửa phụ đề does. */
export function TranscriptPlayer({
  src,
  transcript,
  label,
  action,
}: {
  src: string;
  transcript: TranscriptPayload;
  label: string;
  action?: ReactNode;
}) {
  const t = useTranslations("captures");
  const audio = useRef<HTMLAudioElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [nowMs, setNowMs] = useState(-1);
  const [whole, setWhole] = useState(false);
  const words = useMemo(() => {
    const by = transcript.segments.map(() => [] as TranscriptPayload["words"]);
    for (const word of transcript.words) {
      by[word.segment]?.push(word);
    }
    return by;
  }, [transcript]);
  const at = transcript.segments.findIndex((line) => nowMs >= line.startMs && nowMs < line.endMs);

  // timeupdate comes four times a second, too coarse for a word; a frame loop runs only while it plays.
  useEffect(() => {
    const player = audio.current;
    if (!player) {
      return;
    }
    let frame = 0;
    const follow = () => {
      setNowMs(player.currentTime * MS_PER_S);
      frame = player.paused ? 0 : requestAnimationFrame(follow);
    };
    const start = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(follow);
    };
    const settle = () => setNowMs(player.currentTime * MS_PER_S);
    player.addEventListener("play", start);
    player.addEventListener("seeked", settle);
    player.addEventListener("pause", settle);
    return () => {
      cancelAnimationFrame(frame);
      player.removeEventListener("play", start);
      player.removeEventListener("seeked", settle);
      player.removeEventListener("pause", settle);
    };
  }, []);

  // The box scrolls to the line playing; the page never moves under the reader.
  useEffect(() => {
    const holder = box.current;
    const line = holder?.querySelector<HTMLElement>(`[data-line="${at}"]`);
    if (!holder || !line || whole) {
      return;
    }
    holder.scrollTo({ top: line.offsetTop - holder.offsetTop - line.offsetHeight, behavior: "smooth" });
  }, [at, whole]);

  function playFrom(ms: number): void {
    const player = audio.current;
    if (!player) {
      return;
    }
    player.currentTime = ms / MS_PER_S;
    void player.play();
  }

  return (
    <div className="flex flex-col gap-2">
      <audio ref={audio} controls preload="metadata" src={src} className="h-10 w-full" aria-label={label} />
      <div
        ref={box}
        className={cn("relative flex flex-col gap-0.5 rounded-lg bg-kumo-tint p-1.5", !whole && "max-h-40 overflow-y-auto")}
      >
        {transcript.segments.map((line, index) => {
          const playing = index === at;
          return (
            <button
              key={`${line.startMs}-${index}`}
              type="button"
              data-line={index}
              aria-current={playing || undefined}
              aria-label={t("transcriptPlayFrom", { at: clock(line.startMs) })}
              onClick={() => playFrom(line.startMs)}
              className={cn(
                "flex items-baseline gap-2 rounded-md px-2 py-1 text-start leading-relaxed transition-colors motion-reduce:transition-none",
                playing ? "bg-kumo-base text-kumo-default shadow-xs" : "text-kumo-subtle hover:bg-kumo-base/60",
              )}
            >
              <span className="shrink-0 text-xs tabular-nums text-kumo-subtle">{clock(line.startMs)}</span>
              <span className="min-w-0 text-pretty">
                {playing && words[index]?.length
                  ? words[index].map((word, w) => (
                      <span
                        key={`${word.startMs}-${w}`}
                        className={cn(nowMs >= word.startMs && nowMs < word.endMs && "font-medium text-kumo-strong underline decoration-2 underline-offset-4")}
                      >
                        {`${word.word} `}
                      </span>
                    ))
                  : line.text}
              </span>
            </button>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm text-kumo-subtle">{t(`transcriptSource_${transcript.source}`)}</span>
        <span className="flex flex-wrap items-center gap-1">
          {action}
          {transcript.segments.length > kLinesShown ? (
            <Button variant="ghost" size="sm" onClick={() => setWhole(!whole)}>
              {whole ? t("noteFold") : t("noteWhole")}
            </Button>
          ) : null}
        </span>
      </div>
    </div>
  );
}

/** Sửa phụ đề: one box per line of the transcript; saving sends every line, and the recording is aligned to them again,
 *  or nothing is kept when the words are not what was said (KEHOACH 10.8). */
export function TranscriptEditor({ transcript, path, onSaved }: { transcript: TranscriptPayload; path: string; onSaved: () => void }) {
  const t = useTranslations("captures");
  const common = useTranslations("common");
  const notify = useNotify();
  const faultOf = useFault();
  const [open, setOpen] = useState(false);
  const [lines, setLines] = useState<string[]>([]);
  const [fault, setFault] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => api<TranscriptPayload>(path, { method: "PUT", json: { texts: lines.map((line) => line.trim()) } }),
    onSuccess: () => {
      setOpen(false);
      notify.done(t("transcriptSaved"));
      onSaved();
    },
    onError: (fell: unknown) => setFault(faultOf(fell)),
  });
  const changed = lines.some((line, at) => line.trim() !== transcript.segments[at]?.text);
  const blank = lines.some((line) => line.trim() === "");

  function start(): void {
    setLines(transcript.segments.map((line) => line.text));
    setFault(null);
    setOpen(true);
  }

  return (
    <>
      <Button variant="ghost" size="sm" icon={PencilSimpleIcon} onClick={start}>
        {t("transcriptEdit")}
      </Button>
      <LayerDialog.Root open={open} onOpenChange={setOpen} dismissDisabled={save.isPending}>
        <LayerDialog.Content closeLabel={common("close")}>
          <LayerDialog.Title>{t("transcriptEdit")}</LayerDialog.Title>
          <LayerDialog.Description>{t("transcriptEditLead")}</LayerDialog.Description>
          <LayerDialog.Body>
            <div className="flex flex-col gap-3">
              <ol className="m-0 flex max-h-[50vh] list-none flex-col gap-2 overflow-y-auto p-0.5">
                {lines.map((line, at) => (
                  <li key={`${transcript.segments[at]?.startMs ?? 0}-${at}`} className="flex items-start gap-2">
                    <span className="w-10 shrink-0 pt-2 text-xs tabular-nums text-kumo-subtle">{clock(transcript.segments[at]?.startMs ?? 0)}</span>
                    <InputArea
                      aria-label={t("transcriptLine", { at: clock(transcript.segments[at]?.startMs ?? 0) })}
                      className="min-w-0 flex-1"
                      autoResize
                      minRows={1}
                      maxRows={kEditRowsMax}
                      value={line}
                      onValueChange={(next) => setLines(lines.map((one, index) => (index === at ? next : one)))}
                    />
                  </li>
                ))}
              </ol>
              {fault ? <Banner variant="error" size="sm" icon={<WarningCircleIcon weight="fill" />} title={fault} className="text-pretty" /> : null}
            </div>
          </LayerDialog.Body>
          <LayerDialog.Actions dismissLabel={common("cancel")}>
            <LayerDialog.Actions.Primary loading={save.isPending} disabled={!changed || blank} onClick={() => save.mutate()}>
              {t("transcriptSave")}
            </LayerDialog.Actions.Primary>
          </LayerDialog.Actions>
        </LayerDialog.Content>
      </LayerDialog.Root>
    </>
  );
}
