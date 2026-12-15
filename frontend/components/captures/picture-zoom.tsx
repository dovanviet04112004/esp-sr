"use client";

import { Button, Dialog, Loader, Switch } from "@cloudflare/kumo";
import { CaretLeftIcon, CaretRightIcon, MagnifyingGlassMinusIcon, MagnifyingGlassPlusIcon, XIcon } from "@phosphor-icons/react";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useEffectEvent, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

import { pressing } from "@/components/recording/player";
import { cn } from "@/lib/cn";
import { darkenChrome } from "@/lib/theme";
import { covering, fitted, mixed, nearScale, scaledAt, type Point, type Size, type View } from "@/lib/zoom";

import { BoxMarks, NoPicture } from "./box-overlay";
import { mediaUrl, useTakenAt, type CaptureRow } from "./shared";

const kStep = 1.5;
const kPanShare = 0.2;
const kGlideMs = 180;
const kLabelPx = 14;
const kLinePx = 16;
// How much a px of the wheel scales; a trackpad's pinch comes as a wheel with Ctrl, in far smaller steps.
const kWheel = 0.0015;
const kWheelPinch = 0.01;
// A press that stays this near is a press, not a drag; two within this time and distance are a double one.
const kStillPx = 6;
const kDoubleMs = 320;
const kDoublePx = 32;
// How far a finger takes the fitted picture before letting go acts, and how much of its way a side with nothing gives.
const kSwipePx = 72;
const kStiff = 0.25;
const kElsewhere = "input, textarea, select, [role=menu]";

/** What a capture's picture is shown with, the same over the list, on its own page and full screen (KEHOACH 10.12). */
export interface PictureControls {
  capture: CaptureRow;
  boxes: boolean;
  onBoxes: (shown: boolean) => void;
  /** The capture's place in the filtered set; ‹ › walk it, and a page of one capture has none. */
  at?: number;
  total?: number;
  onPrevious?: () => void;
  onNext?: () => void;
}

/** ‹ › at the picture's two sides, to the capture before and after it. */
export function StepButtons({ onPrevious, onNext, className }: Pick<PictureControls, "onPrevious" | "onNext"> & { className?: string }) {
  const t = useTranslations("captures");
  const sides = [
    { act: onPrevious, Caret: CaretLeftIcon, label: t("viewerNewer"), side: "left-2" },
    { act: onNext, Caret: CaretRightIcon, label: t("viewerOlder"), side: "right-2" },
  ];
  return sides.map(({ act, Caret, label, side }) =>
    act ? (
      <Button
        key={side}
        variant="secondary"
        shape="circle"
        size="lg"
        icon={<Caret weight="bold" />}
        aria-label={label}
        title={label}
        onClick={pressing(act)}
        className={cn("absolute top-1/2 -translate-y-1/2 shadow-md pointer-coarse:size-11", side, className)}
      />
    ) : null,
  );
}

const apart = (one: Point, other: Point): number => Math.hypot(one.x - other.x, one.y - other.y);

function middle(points: Point[]): Point {
  return { x: points.reduce((sum, one) => sum + one.x, 0) / points.length, y: points.reduce((sum, one) => sum + one.y, 0) / points.length };
}

interface Press {
  at: Point;
  still: boolean;
  mouse: boolean;
  ground: boolean;
  sideways: boolean;
}

const pathOf = (link: string | null): string => link?.split("?")[0] ?? "";

/** One picture on a stage: how it lies there, and the wheel, fingers, mouse and keys that move it. The fit follows the
 *  stage when that changes size; another picture starts at its fit. */
function useStage(newest: string | null, { onPrevious, onNext, onClose }: { onPrevious?: () => void; onNext?: () => void; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState<Size | null>(null);
  const [picture, setPicture] = useState<(Size & { link: string }) | null>(null);
  const [view, setView] = useState<View | null>(null);
  const [pull, setPull] = useState<Point | null>(null);
  const [link, setLink] = useState(newest);
  const frame = useRef(0);
  const fingers = useRef(new Map<number, Point>());
  const grip = useRef<{ view: View; centre: Point; span: number } | null>(null);
  const press = useRef<Press | null>(null);
  const tapped = useRef<{ ms: number; at: Point } | null>(null);

  // The same picture comes back under a fresh signature each hour; taking it would drop what is being looked at.
  if (pathOf(newest) !== pathOf(link)) {
    setLink(newest);
    setView(null);
  }
  const loaded = picture?.link === link ? picture : null;
  const fit = loaded && stage ? fitted(loaded, stage) : null;
  const shown = loaded && stage && fit ? (view && view.scale > fit.scale ? covering(view, loaded, stage) : fit) : null;
  const zoomed = shown !== null && fit !== null && shown.scale > fit.scale;
  // Several wheel steps can come before the next drawing; each starts where the one before left the picture.
  const latest = useRef(shown);
  latest.current = shown;

  useEffect(() => {
    const element = box.current;
    if (!element) {
      return undefined;
    }
    // Held first, the keys are the stage's and not the first button's.
    element.focus({ preventScroll: true });
    const watch = new ResizeObserver(() => setStage({ width: element.clientWidth, height: element.clientHeight }));
    watch.observe(element);
    return () => {
      watch.disconnect();
      cancelAnimationFrame(frame.current);
    };
  }, []);

  /** Show a view, null for the fit; glide there when a press asked for it, not a hand that is moving the picture. */
  function go(to: View | null, glide = false): void {
    cancelAnimationFrame(frame.current);
    const from = latest.current;
    const goal = to ?? fit;
    if (!glide || !from || !goal || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      latest.current = goal;
      setView(to);
      return;
    }
    let began = 0;
    const step = (now: number) => {
      began ||= now;
      const share = Math.min(1, (now - began) / kGlideMs);
      setView(share === 1 ? to : mixed(from, goal, 1 - (1 - share) ** 3));
      if (share < 1) {
        frame.current = requestAnimationFrame(step);
      }
    };
    frame.current = requestAnimationFrame(step);
  }

  function zoomTo(scale: number, from: Point, { to = from, base = latest.current, glide = false }: { to?: Point; base?: View | null; glide?: boolean } = {}): void {
    if (!base || !fit || !loaded || !stage) {
      return;
    }
    const next = scaledAt(base, scale, fit.scale, from, to);
    go(next.scale > fit.scale ? covering(next, loaded, stage) : null, glide);
  }

  function zoomBy(factor: number): void {
    if (shown && stage) {
      zoomTo(shown.scale * factor, { x: stage.width / 2, y: stage.height / 2 }, { glide: true });
    }
  }

  /** Between the fit and the picture's own pixels, around a point or the middle of the stage. */
  function toggle(at?: Point): void {
    if (zoomed) {
      go(null, true);
    } else if (fit && stage) {
      zoomTo(nearScale(fit.scale), at ?? { x: stage.width / 2, y: stage.height / 2 }, { glide: true });
    }
  }

  function pan(x: number, y: number): void {
    if (zoomed && shown && loaded && stage) {
      go(covering({ ...shown, x: shown.x + x * stage.width * kPanShare, y: shown.y + y * stage.height * kPanShare }, loaded, stage), true);
    }
  }

  function pointOf(event: { clientX: number; clientY: number }): Point {
    const at = box.current?.getBoundingClientRect();
    return { x: event.clientX - (at?.left ?? 0), y: event.clientY - (at?.top ?? 0) };
  }

  const onWheel = useEffectEvent((event: WheelEvent) => {
    event.preventDefault();
    const px = event.deltaY * (event.deltaMode === WheelEvent.DOM_DELTA_LINE ? kLinePx : 1);
    if (latest.current) {
      zoomTo(latest.current.scale * Math.exp(-px * (event.ctrlKey ? kWheelPinch : kWheel)), pointOf(event));
    }
  });
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    const on = event.target instanceof Element ? event.target : null;
    if (event.altKey || event.ctrlKey || event.metaKey || on?.closest(kElsewhere)) {
      return;
    }
    // ← → walk the set wherever there is one, as in the viewer underneath.
    const sideways = event.shiftKey || !(onPrevious || onNext);
    const acts: Record<string, (() => void) | undefined> = {
      "+": () => zoomBy(kStep),
      "=": () => zoomBy(kStep),
      "-": () => zoomBy(1 / kStep),
      _: () => zoomBy(1 / kStep),
      "0": () => go(null, true),
      ArrowUp: () => pan(0, 1),
      ArrowDown: () => pan(0, -1),
      ArrowLeft: sideways ? () => pan(1, 0) : onPrevious,
      ArrowRight: sideways ? () => pan(-1, 0) : onNext,
    };
    const act = acts[event.key];
    if (act) {
      event.preventDefault();
      act();
    }
  });
  useEffect(() => {
    const element = box.current;
    const wheel = (event: WheelEvent) => onWheel(event);
    const key = (event: KeyboardEvent) => onKey(event);
    // React listens to the wheel passively, where the page under the stage would still scroll or zoom.
    element?.addEventListener("wheel", wheel, { passive: false });
    // On the way down: a dialog keeps the arrow keys from the window on their way up.
    window.addEventListener("keydown", key, true);
    return () => {
      element?.removeEventListener("wheel", wheel);
      window.removeEventListener("keydown", key, true);
    };
  }, []);

  function grab(): void {
    const held = [...fingers.current.values()];
    grip.current = held.length > 0 && latest.current ? { view: latest.current, centre: middle(held), span: held.length > 1 ? apart(held[0], held[1]) : 0 } : null;
  }

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>): void {
    const on = event.target instanceof Element ? event.target : null;
    if (event.button !== 0 || on?.closest("button") || fingers.current.size > 1) {
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    cancelAnimationFrame(frame.current);
    const at = pointOf(event);
    if (fingers.current.size === 0) {
      press.current = { at, still: true, mouse: event.pointerType === "mouse", ground: on?.tagName !== "IMG", sideways: false };
    }
    fingers.current.set(event.pointerId, at);
    grab();
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>): void {
    const pressed = press.current;
    if (!pressed || !fingers.current.has(event.pointerId)) {
      return;
    }
    const at = pointOf(event);
    fingers.current.set(event.pointerId, at);
    const held = [...fingers.current.values()];
    const by = { x: at.x - pressed.at.x, y: at.y - pressed.at.y };
    if (pressed.still && (held.length > 1 || apart(at, pressed.at) > kStillPx)) {
      pressed.still = false;
      pressed.sideways = Math.abs(by.x) > Math.abs(by.y);
    }
    const from = grip.current;
    if (pressed.still || !from || !loaded || !stage) {
      return;
    }
    if (held.length > 1) {
      setPull(null);
      zoomTo(from.view.scale * (apart(held[0], held[1]) / Math.max(1, from.span)), from.centre, { to: middle(held), base: from.view });
    } else if (zoomed) {
      go(covering({ ...from.view, x: from.view.x + at.x - from.centre.x, y: from.view.y + at.y - from.centre.y }, loaded, stage));
    } else if (!pressed.mouse) {
      const open = pressed.sideways ? (by.x > 0 ? onPrevious : onNext) !== undefined : by.y > 0;
      const give = open ? 1 : kStiff;
      setPull(pressed.sideways ? { x: by.x * give, y: 0 } : { x: 0, y: by.y * give });
    }
  }

  function onPointerEnd(event: ReactPointerEvent<HTMLDivElement>): void {
    if (!fingers.current.delete(event.pointerId)) {
      return;
    }
    if (fingers.current.size > 0) {
      grab();
      return;
    }
    const pressed = press.current;
    press.current = null;
    grip.current = null;
    setPull(null);
    if (!pressed || event.type === "pointercancel") {
      return;
    }
    if (pull) {
      const act = pull.x <= -kSwipePx ? onNext : pull.x >= kSwipePx ? onPrevious : pull.y >= kSwipePx ? onClose : undefined;
      act?.();
    } else if (pressed.still) {
      const last = tapped.current;
      const twice = last !== null && event.timeStamp - last.ms < kDoubleMs && apart(last.at, pressed.at) < kDoublePx;
      tapped.current = twice ? null : { ms: event.timeStamp, at: pressed.at };
      if (pressed.ground && !zoomed) {
        onClose();
      } else if (twice) {
        toggle(pressed.at);
      }
    }
  }

  return {
    box,
    shown,
    link,
    picture: loaded,
    zoomed,
    pull,
    zoomBy,
    toggle,
    onPicture: (size: Size) => link && setPicture({ ...size, link }),
    hands: { onPointerDown, onPointerMove, onPointerUp: onPointerEnd, onPointerCancel: onPointerEnd },
  };
}

/** The picture itself with its boxes, whose lines and letters keep their size however far it is enlarged. */
function Picture({
  capture,
  link,
  boxes,
  shown,
  size,
  onPicture,
}: {
  capture: CaptureRow;
  link: string | null;
  boxes: boolean;
  shown: View | null;
  size: Size | null;
  onPicture: (size: Size) => void;
}) {
  const t = useTranslations("captures");
  const [failed, setFailed] = useState(false);
  if (!link || failed) {
    return (
      <div className="flex h-full items-center justify-center">
        <NoPicture capture={capture} />
      </div>
    );
  }
  // The frame detect ran on spans the picture's height and sits centred across it, as BoxedPicture draws it.
  const each = shown && size && capture.width && capture.height ? (size.height / capture.height) * shown.scale : 0;
  return (
    <>
      <img
        src={mediaUrl(link)}
        alt={t("pictureAlt")}
        decoding="async"
        draggable={false}
        className={cn("absolute top-0 left-0 max-w-none", !shown && "invisible")}
        style={shown && size ? { width: size.width * shown.scale, height: size.height * shown.scale, transform: `translate(${shown.x}px, ${shown.y}px)` } : undefined}
        onLoad={(event) => onPicture({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
        onError={() => setFailed(true)}
      />
      {shown && size && each > 0 && boxes ? (
        <BoxMarks
          capture={capture}
          size={kLabelPx / each}
          style={{
            left: shown.x + (size.width * shown.scale - (capture.width ?? 0) * each) / 2,
            top: shown.y,
            width: (capture.width ?? 0) * each,
            height: (capture.height ?? 0) * each,
          }}
        />
      ) : null}
      {shown ? null : (
        <div className="flex h-full items-center justify-center">
          <Loader size="lg" />
        </div>
      )}
    </>
  );
}

function ZoomBody({
  capture,
  boxes,
  onBoxes,
  at,
  total,
  onPrevious,
  onNext,
  onClose,
  onCaption,
  onBar,
}: PictureControls & { onClose: () => void; onCaption: (slot: HTMLElement | null) => void; onBar: (slot: HTMLElement | null) => void }) {
  const t = useTranslations("captures");
  const common = useTranslations("common");
  const format = useFormatter();
  const takenAt = useTakenAt();
  const { box, link, shown, picture, zoomed, pull, zoomBy, toggle, onPicture, hands } = useStage(capture.imageLink, { onPrevious, onNext, onClose });
  const board = capture.device.name ?? capture.device.deviceId;
  useEffect(() => darkenChrome(), []);
  return (
    <div data-mode="dark" data-base-ui-swipe-ignore="" className="flex min-h-0 flex-1 flex-col bg-kumo-canvas text-kumo-default">
      <header className="flex shrink-0 items-center gap-x-3 px-3 pt-[calc(0.5rem+env(safe-area-inset-top))] pb-2 sm:px-5">
        <span className="flex min-w-0 flex-col sm:flex-row sm:items-baseline sm:gap-2">
          <Dialog.Title className="m-0 truncate text-sm font-semibold sm:text-base">{takenAt(capture, "long")}</Dialog.Title>
          <span className="truncate text-xs text-kumo-subtle tabular-nums sm:text-sm">{at && total ? `${board} · ${t("viewerAt", { at, total })}` : board}</span>
        </span>
        <Dialog.Description className="sr-only">{t("zoomKeys")}</Dialog.Description>
        <span className="ms-auto flex shrink-0 items-center gap-1 sm:gap-2">
          {picture && capture.boxes.length > 0 ? (
            // Its knob takes the page's own ground, which here is dark.
            <span className="flex [--color-kumo-base:var(--color-white)]">
              <Switch size="sm" label={t("showBoxes")} checked={boxes} onCheckedChange={onBoxes} />
            </span>
          ) : null}
          {shown ? (
            <span className="flex items-center max-sm:hidden">
              <Button
                variant="ghost"
                shape="square"
                icon={<MagnifyingGlassMinusIcon size={18} />}
                aria-label={t("zoomOut")}
                title={t("zoomOut")}
                disabled={!zoomed}
                onClick={pressing(() => zoomBy(1 / kStep))}
              />
              <Button
                variant="ghost"
                className="min-w-16 justify-center px-1 tabular-nums"
                aria-label={t("zoomToggle", { scale: format.number(shown.scale, { style: "percent" }) })}
                title={t(zoomed ? "zoomFit" : "zoomFull")}
                onClick={pressing(() => toggle())}
              >
                {format.number(shown.scale, { style: "percent" })}
              </Button>
              <Button
                variant="ghost"
                shape="square"
                icon={<MagnifyingGlassPlusIcon size={18} />}
                aria-label={t("zoomIn")}
                title={t("zoomIn")}
                onClick={pressing(() => zoomBy(kStep))}
              />
            </span>
          ) : null}
          <Dialog.Close
            render={(props) => (
              <Button {...props} variant="ghost" shape="square" size="lg" className="pointer-coarse:size-11" icon={<XIcon size={20} />} aria-label={common("close")} title={common("close")} />
            )}
          />
        </span>
      </header>
      <div
        ref={box}
        tabIndex={-1}
        role="group"
        aria-label={t("zoomTitle")}
        className={cn("relative min-h-0 flex-1 touch-none overflow-hidden outline-none select-none", zoomed && "cursor-grab active:cursor-grabbing")}
        {...hands}
      >
        <div
          key={capture.id}
          className={cn("absolute inset-0", !pull && "transition-transform duration-(--motion-swap) ease-kumo motion-reduce:transition-none")}
          style={{ transform: pull ? `translate(${pull.x}px, ${pull.y}px)` : "translate(0px, 0px)" }}
        >
          <Picture capture={capture} link={link} boxes={boxes} shown={shown} size={picture} onPicture={onPicture} />
        </div>
        <div ref={onCaption} className="@container pointer-events-none absolute inset-x-0 bottom-0 mx-auto max-w-3xl" />
        <StepButtons onPrevious={onPrevious} onNext={onNext} className={cn("sm:mx-3", zoomed && "max-sm:hidden")} />
      </div>
      <div ref={onBar} className="mx-auto w-full max-w-3xl shrink-0 px-4 pt-2 pb-[calc(0.75rem+env(safe-area-inset-bottom))] empty:hidden" />
    </div>
  );
}

/** A capture's picture over the whole screen, on a dark ground in either theme: fitted, then enlarged to the board's own
 *  pixels and past them (KEHOACH 10.12). It stays open while ‹ › change the capture. onCaption and onBar hand out the places
 *  where the capture's player puts its subtitle and its controls. */
export function PictureZoom({
  open,
  ...body
}: PictureControls & { open: boolean; onClose: () => void; onCaption: (slot: HTMLElement | null) => void; onBar: (slot: HTMLElement | null) => void }) {
  return (
    <Dialog.Root open={open} onOpenChange={(next) => (next ? null : body.onClose())}>
      <Dialog className="inset-0 flex h-dvh w-full max-w-none translate-none flex-col rounded-none shadow-none ring-0 motion-reduce:duration-0 sm:inset-0 sm:w-full">
        <ZoomBody {...body} />
      </Dialog>
    </Dialog.Root>
  );
}
