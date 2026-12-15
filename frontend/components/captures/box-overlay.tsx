"use client";

import { ImageBrokenIcon, ImageIcon } from "@phosphor-icons/react";
import { useFormatter, useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";

import { cn } from "@/lib/cn";

import { mediaUrl, PERMILLE, useClassName, type CaptureRow } from "./shared";

// A label's height as a share of the frame detect ran on, so it reads the same on any screen the picture fills.
const kLabelShare = 0.03;
const kGlyphWidth = 0.6;
// Board C's frame stands upright, 1920 x 2560 (KEHOACH 3.19): the box a picture without boxes is held in while it loads.
const kUpright = "3 / 4";

/** The picture as a viewer shows it, detect's boxes drawn over it and never into it (KEHOACH 3.19, 10.5).
 *  The boxes' frame spans the picture's height and sits centred across it, as srhost.vision draws them; children lie over
 *  both, sized by the picture's width, as a note's caption is.
 */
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
  const format = useFormatter();
  const nameOf = useClassName();
  const [failed, setFailed] = useState(false);
  const over = children ? <div className="@container pointer-events-none absolute inset-0 overflow-hidden rounded-lg">{children}</div> : null;
  if (!capture.imageLink || failed) {
    const Icon = capture.imageComing ? ImageIcon : ImageBrokenIcon;
    return (
      <div
        className={cn("relative flex w-full items-center justify-center rounded-lg bg-kumo-tint text-kumo-subtle", className)}
        style={{ aspectRatio: kUpright }}
      >
        <span className="flex flex-col items-center gap-2 px-4 text-center text-sm">
          <Icon size={28} aria-hidden />
          {capture.imageLink ? t("pictureFailed") : capture.imageComing ? t("pictureComing") : t("noPicture")}
        </span>
        {over}
      </div>
    );
  }
  const frame = capture.width && capture.height ? { width: capture.width, height: capture.height } : null;
  const size = frame ? frame.height * kLabelShare : 0;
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
      {frame && boxes && capture.boxes.length > 0 ? (
        <svg
          viewBox={`0 0 ${frame.width} ${frame.height}`}
          preserveAspectRatio="xMidYMid meet"
          className="pointer-events-none absolute inset-0 h-full w-full text-kumo-danger"
          aria-hidden
        >
          {capture.boxes.map((box, at) => {
            // The board's corners can cross: a side the network gave as negative.
            const left = Math.min(box.x1, box.x2);
            const top = Math.min(box.y1, box.y2);
            const text = `${nameOf(box.name)} ${format.number(box.scorePermille / PERMILLE, { style: "percent" })}`;
            return (
              <g key={at}>
                <rect
                  x={left}
                  y={top}
                  width={Math.abs(box.x2 - box.x1)}
                  height={Math.abs(box.y2 - box.y1)}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2}
                  vectorEffect="non-scaling-stroke"
                />
                {labels ? (
                  <>
                    <rect x={left} y={Math.max(0, top - size * 1.3)} width={text.length * size * kGlyphWidth + size * 0.6} height={size * 1.3} fill="currentColor" />
                    <text x={left + size * 0.3} y={Math.max(0, top - size * 1.3) + size} fontSize={size} className="fill-kumo-base font-medium">
                      {text}
                    </text>
                  </>
                ) : null}
              </g>
            );
          })}
        </svg>
      ) : null}
      {over}
    </div>
  );
}
