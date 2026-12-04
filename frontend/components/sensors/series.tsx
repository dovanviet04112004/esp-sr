"use client";

import { useFormatter } from "next-intl";
import { useMemo, useRef, useState } from "react";

// The drawing box, near the size a half card draws it at, so its text keeps about its own size.
const W = 420;
const H = 120;
const PAD_TOP = 8;
const PAD_BOTTOM = 18;
const PAD_LEFT = 48;
const PAD_RIGHT = 8;
const GRID_LINES = 3;
const BAR_GAP = 1;

export interface SeriesPoint {
  atMs: number;
  value: number | null;
}

/** One measure over a window as a thin line, or bars for counts, with a crosshair and its value under the pointer
 *  (the dataviz skill's single-series form: no legend, the title names it, one axis). */
export function Series({
  title,
  points,
  fromMs,
  toMs,
  bars = false,
  value,
  tick = value,
}: {
  title: string;
  points: SeriesPoint[];
  fromMs: number;
  toMs: number;
  bars?: boolean;
  /** A value with its unit, for the heading and the pointer. */
  value: (v: number) => string;
  /** A value on the axis, the unit left to the title. */
  tick?: (v: number) => string;
}) {
  const format = useFormatter();
  const box = useRef<SVGSVGElement>(null);
  const [hover, setHover] = useState<SeriesPoint | null>(null);
  const known = points.filter((one): one is { atMs: number; value: number } => one.value !== null);
  const [low, high] = useMemo(() => {
    const values = known.map((one) => one.value);
    const least = bars ? 0 : Math.min(...values);
    const most = Math.max(...values);
    const pad = most === least ? Math.max(1, Math.abs(most) * 0.1) : (most - least) * 0.1;
    return [bars ? 0 : least - pad, most + pad];
  }, [known, bars]);
  const x = (atMs: number) => PAD_LEFT + ((atMs - fromMs) / Math.max(1, toMs - fromMs)) * (W - PAD_LEFT - PAD_RIGHT);
  const y = (v: number) => PAD_TOP + (1 - (v - low) / Math.max(1e-9, high - low)) * (H - PAD_TOP - PAD_BOTTOM);
  const latest = known.at(-1);

  // A gap of more than two buckets breaks the line, so a board that was off reads as off.
  const path = useMemo(() => {
    let d = "";
    let last: number | null = null;
    const step = points.length > 1 ? (points[1].atMs - points[0].atMs) * 2 : Infinity;
    for (const one of known) {
      d += `${last === null || one.atMs - last > step ? "M" : "L"}${x(one.atMs).toFixed(1)},${y(one.value).toFixed(1)}`;
      last = one.atMs;
    }
    return d;
  }, [known, points]); // eslint-disable-line react-hooks/exhaustive-deps

  const barWidth = points.length > 1 ? Math.max(1, x(points[1].atMs) - x(points[0].atMs) - BAR_GAP) : 4;
  const time = (atMs: number) => format.dateTime(new Date(atMs), { hour: "2-digit", minute: "2-digit" });

  function follow(event: React.PointerEvent<SVGSVGElement>): void {
    const rect = box.current?.getBoundingClientRect();
    if (!rect || known.length === 0) {
      return;
    }
    const atMs = fromMs + (((event.clientX - rect.left) / rect.width) * W - PAD_LEFT) / (W - PAD_LEFT - PAD_RIGHT) * (toMs - fromMs);
    setHover(known.reduce((best, one) => (Math.abs(one.atMs - atMs) < Math.abs(best.atMs - atMs) ? one : best)));
  }

  return (
    <figure className="m-0 flex min-w-0 flex-col gap-1">
      <figcaption className="flex items-baseline justify-between gap-2 text-sm">
        <span className="font-medium">{title}</span>
        <span className="text-kumo-subtle tabular-nums">
          {hover && hover.value !== null ? `${time(hover.atMs)} · ${value(hover.value)}` : latest ? value(latest.value) : "—"}
        </span>
      </figcaption>
      <div className="relative">
        <svg
          ref={box}
          viewBox={`0 0 ${W} ${H}`}
          className="h-auto w-full touch-none text-kumo-link select-none"
          role="img"
          aria-label={latest ? `${title}: ${value(latest.value)}` : title}
          onPointerMove={follow}
          onPointerLeave={() => setHover(null)}
        >
          {Array.from({ length: GRID_LINES }, (_, at) => {
            const v = low + ((high - low) * at) / (GRID_LINES - 1);
            return (
              <g key={at}>
                <line x1={PAD_LEFT} x2={W - PAD_RIGHT} y1={y(v)} y2={y(v)} className="stroke-kumo-hairline" strokeWidth={1} />
                <text x={PAD_LEFT - 6} y={y(v) + 4} textAnchor="end" fill="currentColor" className="text-xs text-kumo-subtle tabular-nums">
                  {tick(v)}
                </text>
              </g>
            );
          })}
          {[fromMs, (fromMs + toMs) / 2, toMs].map((atMs, at) => (
            <text key={at} x={x(atMs)} y={H - 4} textAnchor={at === 0 ? "start" : at === 2 ? "end" : "middle"} fill="currentColor" className="text-xs text-kumo-subtle tabular-nums">
              {time(atMs)}
            </text>
          ))}
          {bars ? (
            known.map((one) => (
              <rect key={one.atMs} x={x(one.atMs)} y={y(one.value)} width={barWidth} height={Math.max(0, y(0) - y(one.value))} rx={1} fill="currentColor" />
            ))
          ) : (
            <path d={path} fill="none" stroke="currentColor" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          )}
          {hover && hover.value !== null ? (
            <g>
              <line x1={x(hover.atMs)} x2={x(hover.atMs)} y1={PAD_TOP} y2={H - PAD_BOTTOM} className="stroke-kumo-line" strokeWidth={1} strokeDasharray="3 3" />
              <circle cx={x(hover.atMs)} cy={y(hover.value)} r={4} strokeWidth={2} fill="currentColor" className="stroke-kumo-base" />
            </g>
          ) : null}
        </svg>
      </div>
    </figure>
  );
}
