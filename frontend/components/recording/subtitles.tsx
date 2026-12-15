"use client";

import { Button } from "@cloudflare/kumo";
import { ArrowsInLineVerticalIcon } from "@phosphor-icons/react";
import { useTranslations } from "next-intl";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";

import { cn } from "@/lib/cn";
import { clockOf, cueAt, cueBy, flatOf, wordAt, type Token } from "@/lib/subtitles";

import { pressing, useMoment, usePlayer } from "./player";

// More cues than this scroll inside the box until Xem hết opens them all.
const kCuesShown = 5;

// The word said is bold by a stroke, not by weight: a heavier face is wider and would push the line back and forth.
const kBold = "[-webkit-text-stroke:0.035em_currentColor]";

function Words({ tokens, lit, className }: { tokens: Token[]; lit: number; className: string }) {
  return tokens.map((token, at) => (
    <Fragment key={at}>
      {token.gap}
      <span className={cn("transition-colors duration-75 motion-reduce:transition-none", token.word >= 0 && token.word === lit && className)}>{token.text}</span>
    </Fragment>
  ));
}

/** The cue being said, over the picture as a film shows it: its one or two lines centred at the foot, each on its own dark
 *  ground, the word being said bold and amber. BoxedPicture's box is the container its type is sized by: 42 characters fit
 *  a line whatever the picture's width. Screen readers hear the sound and read the list instead. */
export function Caption() {
  const { cues, words, captions, addStage } = usePlayer();
  const at = useMoment((ms) => cueAt(cues, ms));
  const lit = useMoment((ms) => wordAt(words, ms));
  useEffect(() => addStage(), [addStage]);
  if (!captions || at < 0) {
    return null;
  }
  return (
    <p
      aria-hidden
      className="pointer-events-none absolute inset-x-0 bottom-0 m-0 px-[1cqw] pb-[4cqw] text-center text-[clamp(0.8125rem,4cqw,1.625rem)] leading-[1.5] font-medium text-caption-ink"
    >
      {cues[at].lines.map((line, k) => (
        <span key={k} className="block text-balance">
          <span className="box-decoration-clone rounded-[0.2em] bg-caption-ground px-[0.4em] py-[0.14em]">
            <Words tokens={line} lit={lit} className={cn("text-caption-lit", kBold)} />
          </span>
        </span>
      ))}
    </p>
  );
}

/** The cues as a list that follows the sound: the one said last is raised and kept in the middle of the box, the word being
 *  said bold and coloured, and a cue pressed plays from its start. Scrolling by hand stops the following until Tới câu đang
 *  nói is pressed. note stands under the list and action beside it. */
export function CueList({ note, action }: { note?: ReactNode; action?: ReactNode }) {
  const { cues, words, playing, playFrom } = usePlayer();
  const t = useTranslations("player");
  const box = useRef<HTMLDivElement>(null);
  const [whole, setWhole] = useState(false);
  const [following, setFollowing] = useState(true);
  const [more, setMore] = useState(false);
  const at = useMoment((ms) => (ms > 0 ? cueBy(cues, ms) : -1));
  const lit = useMoment((ms) => wordAt(words, ms));
  const long = cues.length > kCuesShown;
  const boxed = long && !whole;

  useEffect(() => {
    const holder = box.current;
    const row = holder?.querySelector<HTMLElement>(`[data-cue="${at}"]`);
    if (!holder || !row || !following || !boxed) {
      return;
    }
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    holder.scrollTo({ top: row.offsetTop - (holder.clientHeight - row.offsetHeight) / 2, behavior: calm ? "auto" : "smooth" });
  }, [at, following, boxed]);

  // The foot of the box fades while it hides more cues, as a strip of tabs does.
  useEffect(() => {
    const holder = box.current;
    if (!holder || !boxed) {
      setMore(false);
      return undefined;
    }
    const check = () => setMore(holder.scrollTop + holder.clientHeight < holder.scrollHeight - 4);
    check();
    const watch = new ResizeObserver(check);
    watch.observe(holder);
    holder.addEventListener("scroll", check, { passive: true });
    return () => {
      watch.disconnect();
      holder.removeEventListener("scroll", check);
    };
  }, [boxed, cues]);

  const away = () => {
    if (boxed && playing) {
      setFollowing(false);
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="relative">
        <div
          ref={box}
          onWheel={away}
          onTouchMove={away}
          className={cn(
            "relative flex flex-col gap-0.5 rounded-lg bg-kumo-tint p-1.5",
            boxed && "max-h-60 overflow-y-auto overscroll-contain sm:max-h-80",
            more && "[mask-image:linear-gradient(to_bottom,black_calc(100%-2.5rem),transparent)]",
          )}
        >
          {cues.map((cue, index) => {
            const said = index === at;
            return (
              <button
                key={`${cue.startMs}-${index}`}
                type="button"
                data-cue={index}
                aria-current={said || undefined}
                aria-label={t("playFrom", { at: clockOf(cue.startMs), text: flatOf(cue).map((token) => token.text).join(" ") })}
                onClick={pressing(() => {
                  setFollowing(true);
                  playFrom(cue.startMs);
                })}
                className={cn(
                  "flex shrink-0 cursor-pointer items-baseline gap-2.5 rounded-md px-2 py-1.5 text-start leading-relaxed transition-colors motion-reduce:transition-none",
                  said ? "bg-kumo-base text-kumo-default shadow-xs" : "text-kumo-subtle hover:bg-kumo-base/60",
                )}
              >
                <span className="w-8 shrink-0 text-xs text-kumo-subtle tabular-nums">{clockOf(cue.startMs)}</span>
                <span className="min-w-0 text-pretty">
                  <Words tokens={flatOf(cue)} lit={said ? lit : -1} className={cn("text-kumo-link", kBold)} />
                </span>
              </button>
            );
          })}
        </div>
        {boxed && !following && playing ? (
          <Button
            variant="secondary"
            size="sm"
            icon={ArrowsInLineVerticalIcon}
            className="absolute bottom-2 left-1/2 -translate-x-1/2 shadow-md"
            onClick={pressing(() => setFollowing(true))}
          >
            {t("follow")}
          </Button>
        ) : null}
      </div>
      {note || action || long ? (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <span className="min-w-0 text-sm text-pretty text-kumo-subtle">{note}</span>
          <span className="ms-auto flex flex-wrap items-center gap-1">
            {action}
            {long ? (
              <Button variant="ghost" size="sm" onClick={() => setWhole(!whole)}>
                {t(whole ? "fold" : "whole")}
              </Button>
            ) : null}
          </span>
        </div>
      ) : null}
    </div>
  );
}
