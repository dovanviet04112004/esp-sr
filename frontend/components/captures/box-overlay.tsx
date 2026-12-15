"use client";

import { ImageBrokenIcon, ImageIcon } from "@phosphor-icons/react";
import { useFormatter, useTranslations } from "next-intl";
import { useState, type CSSProperties, type ReactNode } from "react";

import { cn } from "@/lib/cn";

import { mediaUrl, PERMILLE, useClassName, type CaptureRow } from "./shared";

// A label's height as a share of the frame detect ran on, so it reads the same on any screen the picture fills.
const kLabelShare = 0.03;
const kGlyphWidth = 0.6;
// Board C's frame stands upright, 1920 x 2560 (KEHOACH 3.19): the box a picture without boxes is held in while it loads.
const kUpright = "3 / 4";

/** Detect's boxes drawn over a picture, never into it (KEHOACH 3.19, 10.5). They fill the element they are placed in by
 *  className or style, which spans the frame detect ran on; size is a label's letters in that frame's pixels. Every label
 *  lies over every line, so none is struck through. */
export function BoxMarks({
  capture,
  size,
  labels = true,
  className,
  style,
}: {
  capture: Pick<CaptureRow, "width" | "height" | "boxes">;
  size: number;
  labels?: boolean;
  className?: string;
  style?: CSSProperties;
}) {
  const format = useFormatter();
  const nameOf = useClassName();
  if (!capture.width || !capture.height || capture.boxes.length === 0) {
    return null;
  }
  // The board's corners can cross: a side the network gave as negative.
  const marks = capture.boxes.map((box) => ({
    box: { x: Math.min(box.x1, box.x2), y: Math.min(box.y1, box.y2), width: Math.abs(box.x2 - box.x1), height: Math.abs(box.y2 - box.y1) },
    text: `${nameOf(box.name)} ${format.number(box.scorePermille / PERMILLE, { style: "percent" })}`,
  }));
  return (
    <svg
      viewBox={`0 0 ${capture.width} ${capture.height}`}
      preserveAspectRatio="xMidYMid meet"
      className={cn("pointer-events-none absolute overflow-visible text-mark", className)}
      style={style}
      aria-hidden
    >
      {marks.map((mark, at) => (
        <rect key={at} {...mark.box} fill="none" stroke="currentColor" strokeWidth={2} vectorEffect="non-scaling-stroke" />
      ))}
      {labels
        ? marks.map(({ box: { x, y }, text }, at) => {
            const top = Math.max(0, y - size * 1.3);
            return (
              <g key={at}>
                <rect x={x} y={top} width={text.length * size * kGlyphWidth + size * 0.6} height={size * 1.3} fill="currentColor" />
                <text x={x + size * 0.3} y={top + size} fontSize={size} className="fill-mark-ink font-medium">
                  {text}
                </text>
              </g>
            );
          })
        : null}
    </svg>
  );
}

/** Why a capture shows no picture: it is still on its way, there is none, or it did not load. */
export function NoPicture({ capture }: { capture: Pick<CaptureRow, "imageLink" | "imageComing"> }) {
  const t = useTranslations("captures");
  const Icon = capture.imageComing ? ImageIcon : ImageBrokenIcon;
  return (
    <span className="flex flex-col items-center gap-2 px-4 text-center text-sm text-kumo-subtle">
      <Icon size={28} aria-hidden />
      {capture.imageLink ? t("pictureFailed") : capture.imageComing ? t("pictureComing") : t("noPicture")}
    </span>
  );
}

/** The picture as a viewer shows it with detect's boxes over it. The boxes' frame spans the picture's height and sits
 *  centred across it, as srhost.vision draws them; children lie over both, sized by the picture's width, as a note's
 *  caption is. */
export function BoxedPicture({
  capture,
  boxes = true,
  labels = true,
  className,
  children,
}: {
  capture: Pick<CaptureRow, "imageLink" | "imageComing" | "width" | "height" | "boxes">;
  boxes?: boolean;
  labels?: boolean;
  className?: string;
  children?: ReactNode;
}) {
  const t = useTranslations("captures");
  const [failed, setFailed] = useState(false);
  const over = children ? <div className="@container pointer-events-none absolute inset-0 overflow-hidden rounded-lg">{children}</div> : null;
  if (!capture.imageLink || failed) {
    return (
      <div className={cn("relative flex w-full items-center justify-center rounded-lg bg-kumo-tint", className)} style={{ aspectRatio: kUpright }}>
        <NoPicture capture={capture} />
        {over}
      </div>
    );
  }
  const frame = capture.width && capture.height ? { width: capture.width, height: capture.height } : null;
  return (
    <div
      className={cn("relative w-full overflow-hidden rounded-lg bg-kumo-tint", className)}
      style={{ aspectRatio: frame ? `${frame.width} / ${frame.height}` : kUpright }}
    >
      <img
        src={mediaUrl(capture.imageLink)}
        alt={t("pictureAlt")}
        loading="lazy"
        decoding="async"
        className="absolute inset-0 h-full w-full object-contain"
        onError={() => setFailed(true)}
      />
      {frame && boxes ? <BoxMarks capture={capture} size={frame.height * kLabelShare} labels={labels} className="inset-0 h-full w-full" /> : null}
      {over}
    </div>
  );
}
