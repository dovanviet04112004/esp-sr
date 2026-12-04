"use client";

import { Button, cn } from "@cloudflare/kumo";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState } from "react";

import type { TranscriptPayload } from "@/lib/generated/transcript";

const MS_PER_S = 1000;
const S_PER_MIN = 60;
// More lines than this scroll inside the box until Xem hết opens them all.
const kLinesShown = 4;

function clock(ms: number): string {
  const s = Math.floor(ms / MS_PER_S);
  return `${Math.floor(s / S_PER_MIN)}:${String(s % S_PER_MIN).padStart(2, "0")}`;
}

/** A recording with its words as subtitles (KEHOACH 10.8): the line playing lights up and its box follows it, the word
 *  playing stands out, and a line pressed plays from its start. */
export function TranscriptPlayer({ src, transcript, label }: { src: string; transcript: TranscriptPayload; label: string }) {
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
        {transcript.segments.length > kLinesShown ? (
          <Button variant="ghost" size="sm" onClick={() => setWhole(!whole)}>
            {whole ? t("noteFold") : t("noteWhole")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
