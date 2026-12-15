"use client";

import { Button, DropdownMenu } from "@cloudflare/kumo";
import {
  ArrowClockwiseIcon,
  ArrowCounterClockwiseIcon,
  ClosedCaptioningIcon,
  CopyIcon,
  DotsThreeIcon,
  FileAudioIcon,
  PauseIcon,
  PlayIcon,
  SkipBackIcon,
  SkipForwardIcon,
  SubtitlesIcon,
  WarningCircleIcon,
} from "@phosphor-icons/react";
import { useFormatter, useTranslations } from "next-intl";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";

import { useNotify } from "@/components/ui/notify";
import { cn } from "@/lib/cn";
import type { TranscriptPayload } from "@/lib/generated/transcript";
import { clockOf, cuesOf, srtOf, textOf, type Cue } from "@/lib/subtitles";

const MS_PER_S = 1000;
const kStepMs = 5000;
const kNudgeMs = 1000;
// Câu trước goes to the start of the cue playing once it has run this long, as every music player's button does.
const kRestartMs = 1000;
const kRates = [0.75, 1, 1.25, 1.5, 1.75, 2] as const;
// More cues than this would draw the track as a comb.
const kTicksMax = 60;
const kCaptionsStore = "player:captions";
const kTyping = "textarea, select, [contenteditable=true], [role=menu], [role=combobox], input:not([type=range], [type=checkbox])";
const kPressable = "button, a, summary, [role=switch], [role=tab], [role=menuitem]";

/** Where the sound is, outside React: only what reads a changed moment draws again, not the page sixty times a second. */
class Clock {
  ms = 0;
  private readonly listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  set(ms: number): void {
    if (ms !== this.ms) {
      this.ms = ms;
      this.listeners.forEach((listener) => listener());
    }
  }
}

interface Player {
  clock: Clock;
  cues: Cue[];
  words: TranscriptPayload["words"];
  text: string;
  /** The recording's newest signed link, and what its downloads are called. */
  src: string;
  fileName: string;
  playing: boolean;
  failed: boolean;
  lengthMs: number;
  rate: number;
  captions: boolean;
  /** Pictures on the page that show the captions: without one there is nothing to switch off. */
  stages: number;
  toggle: () => void;
  seek: (ms: number) => void;
  /** Play from a moment, to another one or to the end. */
  playFrom: (ms: number, untilMs?: number) => void;
  step: (by: 1 | -1) => void;
  setRate: (rate: number) => void;
  setCaptions: (shown: boolean) => void;
  addStage: () => () => void;
  /** Keys go to a dialog over the player while it is open. */
  holdKeys: (held: boolean) => void;
  retry: () => void;
}

const PlayerContext = createContext<Player | null>(null);

export function usePlayer(): Player {
  const player = useContext(PlayerContext);
  if (!player) {
    throw new Error("outside a RecordingPlayer");
  }
  return player;
}

/** What select makes of the moment playing; the caller draws again only when the answer changes. */
export function useMoment(select: (ms: number) => number): number {
  const { clock } = usePlayer();
  return useSyncExternalStore(
    clock.subscribe,
    () => select(clock.ms),
    () => select(0),
  );
}

function captionsKept(): boolean {
  try {
    return window.localStorage.getItem(kCaptionsStore) !== "off";
  } catch {
    return true;
  }
}

function keepCaptions(shown: boolean): void {
  try {
    window.localStorage.setItem(kCaptionsStore, shown ? "on" : "off");
  } catch {
    return;
  }
}

/** One recording and everything that plays it: the bar, the caption over its picture and its cue list share the sound this
 *  holds (KEHOACH 10.8). Without a transcript it is a plain player. keys takes the page's shortcuts: space or K, J, L,
 *  comma, full stop, C. */
export function RecordingPlayer({
  src,
  transcript,
  lengthMs,
  fileName,
  keys = true,
  children,
}: {
  src: string;
  transcript: TranscriptPayload | null;
  lengthMs: number;
  /** What its downloads are called, without an extension. */
  fileName: string;
  keys?: boolean;
  children: ReactNode;
}) {
  const audio = useRef<HTMLAudioElement>(null);
  const [clock] = useState(() => new Clock());
  const [link, setLink] = useState(src);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const [foundMs, setFoundMs] = useState(0);
  const [rate, setRate] = useState(1);
  const [captions, setShown] = useState(true);
  const [stages, setStages] = useState(0);
  const untilMs = useRef<number | null>(null);
  const keysHeld = useRef(false);
  const cues = useMemo(() => (transcript ? cuesOf(transcript) : []), [transcript]);
  const wholeMs = foundMs || lengthMs;

  // The same recording comes back under a fresh signature each hour; taking it mid-play would start the sound over.
  if (src.split("?")[0] !== link.split("?")[0]) {
    setLink(src);
    setFailed(false);
  }
  useEffect(() => setShown(captionsKept()), []);

  useEffect(() => {
    const element = audio.current;
    if (!element) {
      return undefined;
    }
    let frame = 0;
    const read = () => {
      clock.set(element.currentTime * MS_PER_S);
      if (untilMs.current !== null && clock.ms >= untilMs.current) {
        untilMs.current = null;
        element.pause();
      }
    };
    const follow = () => {
      read();
      frame = element.paused ? 0 : requestAnimationFrame(follow);
    };
    const start = () => {
      setPlaying(true);
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(follow);
    };
    const stop = () => {
      setPlaying(false);
      read();
    };
    const measure = () => setFoundMs(Number.isFinite(element.duration) ? element.duration * MS_PER_S : 0);
    const fail = () => {
      setFailed(true);
      setPlaying(false);
    };
    const heard: [string, () => void][] = [
      ["play", start],
      ["pause", stop],
      ["ended", stop],
      ["seeked", read],
      ["timeupdate", read],
      ["loadedmetadata", measure],
      ["durationchange", measure],
      ["error", fail],
    ];
    heard.forEach(([name, act]) => element.addEventListener(name, act));
    measure();
    return () => {
      cancelAnimationFrame(frame);
      heard.forEach(([name, act]) => element.removeEventListener(name, act));
      element.pause();
    };
  }, [clock]);

  useEffect(() => {
    if (audio.current) {
      audio.current.playbackRate = rate;
    }
  }, [rate, link]);

  const act = useMemo(() => {
    const seek = (ms: number) => {
      const element = audio.current;
      if (element) {
        untilMs.current = null;
        const end = Number.isFinite(element.duration) ? element.duration * MS_PER_S : ms;
        element.currentTime = Math.max(0, Math.min(ms, end)) / MS_PER_S;
        clock.set(element.currentTime * MS_PER_S);
      }
    };
    const play = () => void audio.current?.play().catch(() => undefined);
    return {
      seek,
      toggle: () => {
        untilMs.current = null;
        if (audio.current?.paused) {
          play();
        } else {
          audio.current?.pause();
        }
      },
      playFrom: (ms: number, until?: number) => {
        seek(ms);
        untilMs.current = until ?? null;
        play();
      },
      step: (by: 1 | -1) => {
        const next = by > 0 ? cues.find((cue) => cue.startMs > clock.ms + 1) : cues.filter((cue) => cue.startMs < clock.ms - kRestartMs).at(-1);
        if (next || by < 0) {
          seek(next?.startMs ?? 0);
        }
      },
      retry: () => {
        setFailed(false);
        setLink(src);
        audio.current?.load();
      },
      holdKeys: (held: boolean) => {
        keysHeld.current = held;
      },
    };
  }, [clock, cues, src]);

  const setCaptions = useCallback((shown: boolean) => {
    setShown(shown);
    keepCaptions(shown);
  }, []);
  const addStage = useCallback(() => {
    setStages((held) => held + 1);
    return () => setStages((held) => held - 1);
  }, []);

  useEffect(() => {
    if (!keys) {
      return undefined;
    }
    const acts: Record<string, () => void> = {
      " ": act.toggle,
      k: act.toggle,
      j: () => act.seek(clock.ms - kStepMs),
      l: () => act.seek(clock.ms + kStepMs),
      ",": () => act.step(-1),
      ".": () => act.step(1),
      c: () => setCaptions(!captions),
    };
    const onKey = (event: KeyboardEvent) => {
      const at = event.target instanceof HTMLElement ? event.target : null;
      const named = acts[event.key.toLowerCase()];
      if (!named || keysHeld.current || event.altKey || event.ctrlKey || event.metaKey || at?.closest(kTyping)) {
        return;
      }
      if (event.key === " " && at?.closest(kPressable)) {
        return;
      }
      event.preventDefault();
      named();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [keys, act, clock, captions, setCaptions]);

  const player = useMemo<Player>(
    () => ({
      clock,
      cues,
      words: transcript?.words ?? [],
      text: transcript?.text ?? "",
      src,
      fileName,
      playing,
      failed,
      lengthMs: wholeMs,
      rate,
      captions,
      stages,
      setRate,
      setCaptions,
      addStage,
      ...act,
    }),
    [clock, cues, transcript, src, fileName, playing, failed, wholeMs, rate, captions, stages, setCaptions, addStage, act],
  );

  return (
    <PlayerContext.Provider value={player}>
      <audio ref={audio} src={link} preload="metadata" />
      {children}
    </PlayerContext.Provider>
  );
}

/** An onClick that lets go of the button after a mouse press, so the space bar that follows plays or stops the sound. */
export function pressing(action: () => void): (event: ReactMouseEvent<HTMLElement>) => void {
  return (event) => {
    action();
    if (event.detail > 0) {
      event.currentTarget.blur();
    }
  };
}

function Jump({ back }: { back: boolean }) {
  const Arrow = back ? ArrowCounterClockwiseIcon : ArrowClockwiseIcon;
  return (
    <span className="relative inline-flex size-6 items-center justify-center" aria-hidden>
      <Arrow size={24} />
      <span className="absolute text-[0.5625rem] leading-none font-bold">{kStepMs / MS_PER_S}</span>
    </span>
  );
}

/** The track with a gap where each cue opens, as chapters are drawn; a mouse over it reads the moment and its words. */
function Scrubber() {
  const { clock, cues, lengthMs, seek } = usePlayer();
  const t = useTranslations("player");
  const track = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [hoverMs, setHoverMs] = useState<number | null>(null);
  const second = useMoment((ms) => Math.floor(ms / MS_PER_S));
  const ticks = cues.length <= kTicksMax ? cues.slice(1).filter((cue) => cue.startMs < lengthMs) : [];
  const hovered = hoverMs === null ? undefined : cues.find((cue) => hoverMs >= cue.startMs && hoverMs < cue.endMs);
  // Half the bubble's width, which keeps it over the track at both ends: max-w-56 with words, a time alone without.
  const half = hovered ? "7rem" : "1.5rem";

  useEffect(() => {
    const draw = () => {
      const share = lengthMs > 0 ? Math.min(1, clock.ms / lengthMs) : 0;
      track.current?.style.setProperty("--played", String(share));
      if (input.current) {
        input.current.value = String(Math.round(clock.ms));
      }
    };
    draw();
    return clock.subscribe(draw);
  }, [clock, lengthMs]);

  function look(event: ReactPointerEvent<HTMLDivElement>): void {
    if (event.pointerType !== "mouse") {
      return;
    }
    const box = event.currentTarget.getBoundingClientRect();
    setHoverMs(Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)) * lengthMs);
  }

  return (
    <div
      ref={track}
      className="group relative flex h-5 items-center"
      data-base-ui-swipe-ignore=""
      onPointerMove={look}
      onPointerLeave={() => setHoverMs(null)}
    >
      <input
        ref={input}
        type="range"
        min={0}
        max={Math.max(1, Math.round(lengthMs))}
        step={10}
        defaultValue={0}
        aria-label={t("position")}
        aria-valuetext={t("positionOf", { at: clockOf(second * MS_PER_S), total: clockOf(lengthMs) })}
        onChange={(event) => seek(Number(event.target.value))}
        onKeyDown={(event) => {
          const by = { ArrowLeft: -kNudgeMs, ArrowDown: -kNudgeMs, ArrowRight: kNudgeMs, ArrowUp: kNudgeMs }[event.key];
          if (by) {
            event.preventDefault();
            seek(clock.ms + by);
          }
        }}
        className="peer absolute inset-x-0 top-1/2 z-10 m-0 h-full w-full -translate-y-1/2 cursor-pointer opacity-0"
      />
      <div className="relative h-1 w-full overflow-hidden rounded-full bg-kumo-fill transition-[height] duration-(--motion-press) group-hover:h-1.5 motion-reduce:transition-none">
        <div className="h-full w-full origin-left scale-x-(--played) bg-kumo-brand" />
        {ticks.map((cue) => (
          <span key={cue.startMs} className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-kumo-base" style={{ left: `${(cue.startMs / lengthMs) * 100}%` }} aria-hidden />
        ))}
      </div>
      <span
        className="pointer-events-none absolute left-[calc(var(--played)*100%)] size-3 -translate-x-1/2 rounded-full bg-kumo-brand shadow-sm ring-kumo-focus transition-transform duration-(--motion-press) group-hover:scale-125 peer-focus-visible:ring-2 peer-focus-visible:ring-offset-2 motion-reduce:transition-none"
        aria-hidden
      />
      {hoverMs !== null && lengthMs > 0 ? (
        <span
          className="pointer-events-none absolute bottom-full z-20 mb-1 flex w-max max-w-56 -translate-x-1/2 flex-col items-center rounded-md bg-kumo-contrast px-2 py-1 text-center text-xs text-kumo-inverse shadow-md"
          style={{ left: `clamp(${half}, ${(hoverMs / lengthMs) * 100}%, calc(100% - ${half}))` }}
          aria-hidden
        >
          <span className="font-medium tabular-nums">{clockOf(hoverMs)}</span>
          {hovered ? <span className="line-clamp-2 opacity-80">{textOf(hovered)}</span> : null}
        </span>
      ) : null}
    </div>
  );
}

function save(name: string, file: Blob): void {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = name;
  link.click();
  URL.revokeObjectURL(link.href);
}

function SpeedMenu() {
  const { rate, setRate } = usePlayer();
  const t = useTranslations("player");
  const format = useFormatter();
  return (
    <DropdownMenu>
      <DropdownMenu.Trigger
        render={
          <Button variant="ghost" size="base" className="min-w-11 justify-center px-1.5 font-medium tabular-nums" aria-label={t("speedOf", { rate })} title={t("speed")}>
            {`${format.number(rate)}×`}
          </Button>
        }
      />
      <DropdownMenu.Content align="end">
        <DropdownMenu.RadioGroup value={rate} onValueChange={(next: number) => setRate(next)}>
          {kRates.map((one) => (
            <DropdownMenu.RadioItem key={one} value={one} closeOnClick>
              <span className="tabular-nums">{one === 1 ? t("speedNormal") : `${format.number(one)}×`}</span>
              <DropdownMenu.RadioItemIndicator />
            </DropdownMenu.RadioItem>
          ))}
        </DropdownMenu.RadioGroup>
      </DropdownMenu.Content>
    </DropdownMenu>
  );
}

/** The sound and the subtitles as files of one name, so a pair sorts together, and the words for pasting elsewhere. */
function FilesMenu() {
  const { cues, text, src, fileName } = usePlayer();
  const t = useTranslations("player");
  const notify = useNotify();
  // The api's answer names the sound after the board's card; saved from here it takes the subtitles' name.
  const saveSound = async () => {
    try {
      const answer = await fetch(src);
      if (!answer.ok) {
        throw new Error(String(answer.status));
      }
      save(`${fileName}.wav`, await answer.blob());
    } catch {
      notify.failed(t("wavFailed"));
    }
  };
  const copy = () => {
    navigator.clipboard.writeText(text).then(
      () => notify.done(t("copied")),
      () => notify.failed(t("copyFailed")),
    );
  };
  return (
    <DropdownMenu>
      <DropdownMenu.Trigger
        render={<Button variant="ghost" shape="square" icon={<DotsThreeIcon weight="bold" size={20} />} aria-label={t("files")} title={t("files")} />}
      />
      <DropdownMenu.Content align="end">
        <DropdownMenu.Item icon={FileAudioIcon} onClick={() => void saveSound()}>
          {t("wav")}
        </DropdownMenu.Item>
        {cues.length > 0 ? (
          <>
            <DropdownMenu.Item icon={SubtitlesIcon} onClick={() => save(`${fileName}.srt`, new Blob([srtOf(cues)], { type: "application/x-subrip" }))}>
              {t("srt")}
            </DropdownMenu.Item>
            <DropdownMenu.Item icon={CopyIcon} onClick={copy}>
              {t("copy")}
            </DropdownMenu.Item>
          </>
        ) : null}
      </DropdownMenu.Content>
    </DropdownMenu>
  );
}

/** The player's controls: the track, then play, steps, the time, and on the right speed, captions and files. Câu trước and
 *  Câu sau give way on a narrow bar, where the cue list does their work. */
export function PlayerBar({ label, className }: { label: string; className?: string }) {
  const { cues, playing, failed, lengthMs, captions, stages, toggle, seek, step, clock, setCaptions, retry } = usePlayer();
  const t = useTranslations("player");
  const second = useMoment((ms) => Math.floor(ms / MS_PER_S));
  if (failed) {
    return (
      <div className={cn("flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-kumo-tint px-3 py-2 text-sm", className)} role="alert">
        <span className="flex min-w-0 items-center gap-2 text-pretty">
          <WarningCircleIcon size={18} className="shrink-0 text-kumo-danger" aria-hidden />
          {t("failed")}
        </span>
        <Button variant="secondary" size="sm" className="ms-auto" onClick={retry}>
          {t("retry")}
        </Button>
      </div>
    );
  }
  const side = "@max-[25rem]/player:hidden";
  return (
    <div role="group" aria-label={label} className={cn("@container/player flex flex-col gap-0.5", className)}>
      <Scrubber />
      <div className="flex items-center gap-0.5">
        <Button
          variant="primary"
          shape="circle"
          size="lg"
          className="me-1 pointer-coarse:size-11"
          icon={playing ? <PauseIcon weight="fill" size={18} /> : <PlayIcon weight="fill" size={18} />}
          aria-label={t(playing ? "pause" : "play")}
          title={t(playing ? "pause" : "play")}
          onClick={pressing(toggle)}
        />
        {cues.length > 1 ? (
          <Button
            variant="ghost"
            shape="square"
            className={side}
            icon={<SkipBackIcon weight="fill" size={18} />}
            aria-label={t("previous")}
            title={t("previous")}
            onClick={pressing(() => step(-1))}
          />
        ) : null}
        <Button variant="ghost" shape="square" icon={<Jump back />} aria-label={t("back")} title={t("back")} onClick={pressing(() => seek(clock.ms - kStepMs))} />
        <Button variant="ghost" shape="square" icon={<Jump back={false} />} aria-label={t("forward")} title={t("forward")} onClick={pressing(() => seek(clock.ms + kStepMs))} />
        {cues.length > 1 ? (
          <Button
            variant="ghost"
            shape="square"
            className={side}
            icon={<SkipForwardIcon weight="fill" size={18} />}
            aria-label={t("next")}
            title={t("next")}
            onClick={pressing(() => step(1))}
          />
        ) : null}
        <span className="ms-1.5 text-sm whitespace-nowrap text-kumo-subtle tabular-nums" aria-hidden>
          <span className="text-kumo-default">{clockOf(second * MS_PER_S)}</span>
          {` / ${clockOf(lengthMs)}`}
        </span>
        <span className="ms-auto flex items-center gap-0.5">
          <SpeedMenu />
          {cues.length > 0 && stages > 0 ? (
            <Button
              variant="ghost"
              shape="square"
              icon={<ClosedCaptioningIcon weight={captions ? "fill" : "regular"} size={20} />}
              className={cn(!captions && "text-kumo-subtle")}
              aria-label={t("captions")}
              aria-pressed={captions}
              title={t(captions ? "captionsHide" : "captionsShow")}
              onClick={pressing(() => setCaptions(!captions))}
            />
          ) : null}
          <FilesMenu />
        </span>
      </div>
    </div>
  );
}
