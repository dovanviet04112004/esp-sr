"use client";

import { ArrowSquareOutIcon } from "@phosphor-icons/react";
import { useFormatter, useTranslations } from "next-intl";

import { Link, useRouter } from "@/i18n/navigation";

const W = 480;
const H = 200;
const PAD = 20;
const EARTH_M = 6_371_000;
const DEG = Math.PI / 180;
const OSM_ZOOM = 17;
// A track this small is a board that stays put; the box would only magnify the GPS's own wander.
const STILL_M = 25;
const SCALE_STEPS_M = [5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000];

export interface Place {
  lat: number;
  lon: number;
}

/** Where a capture was taken, which opens it. */
export interface Shot extends Place {
  id: string;
  at: string;
}

const SHOT_SIZE = 9;

function metresBetween(a: Place, b: Place): number {
  const x = (b.lon - a.lon) * DEG * Math.cos(((a.lat + b.lat) / 2) * DEG);
  const y = (b.lat - a.lat) * DEG;
  return Math.hypot(x, y) * EARTH_M;
}

/** Where a board was over a window, drawn here from its own fixes with a scale, never on tiles fetched from outside: a
 *  map service would learn every board's place on each view. The person opens OpenStreetMap only by pressing the link.
 *  Its captures with a place sit on it as squares, each opening its capture. */
export function Track({ track, shots = [], capturesHref }: { track: Place[]; shots?: Shot[]; capturesHref?: string }) {
  const t = useTranslations("devices");
  const format = useFormatter();
  const router = useRouter();
  const last = track.at(-1) ?? shots.at(-1);
  if (!last) {
    return <p className="m-0 text-sm text-kumo-subtle">{t("trackNone")}</p>;
  }
  const lats = [...track, ...shots].map((one) => one.lat);
  const lons = [...track, ...shots].map((one) => one.lon);
  const south = Math.min(...lats);
  const north = Math.max(...lats);
  const west = Math.min(...lons);
  const east = Math.max(...lons);
  const spanM = metresBetween({ lat: south, lon: west }, { lat: north, lon: east });
  const osm = `https://www.openstreetmap.org/?mlat=${last.lat}&mlon=${last.lon}#map=${OSM_ZOOM}/${last.lat}/${last.lon}`;
  const link = (
    <a href={osm} target="_blank" rel="noreferrer" className="flex items-center gap-1 self-start text-sm text-kumo-link hover:underline">
      <ArrowSquareOutIcon size={14} aria-hidden />
      {t("trackOpen")}
    </a>
  );
  if (spanM < STILL_M) {
    return (
      <div className="flex flex-col gap-1">
        <p className="m-0 text-sm">{t("trackStill", { place: `${last.lat.toFixed(6)}, ${last.lon.toFixed(6)}`, metres: Math.round(spanM) })}</p>
        {shots.length > 0 && capturesHref ? (
          <Link href={capturesHref} className="self-start text-sm text-kumo-link hover:underline">
            {t("trackShotsStill", { count: shots.length })}
          </Link>
        ) : null}
        {link}
      </div>
    );
  }
  // Equirectangular: a degree of longitude shrinks with the cosine of the latitude, so the shape keeps its proportions.
  const shrink = Math.cos(((south + north) / 2) * DEG);
  const wideM = (east - west) * shrink;
  const tallM = north - south;
  const scale = Math.min((W - 2 * PAD) / Math.max(wideM, 1e-9), (H - 2 * PAD) / Math.max(tallM, 1e-9));
  const x = (one: Place) => PAD + (one.lon - west) * shrink * scale + ((W - 2 * PAD) - wideM * scale) / 2;
  const y = (one: Place) => PAD + (north - one.lat) * scale + ((H - 2 * PAD) - tallM * scale) / 2;
  const metresPerUnit = spanM / Math.hypot(wideM * scale, tallM * scale);
  const barM = SCALE_STEPS_M.filter((step) => step / metresPerUnit <= (W - 2 * PAD) / 3).at(-1) ?? SCALE_STEPS_M[0];
  const barW = barM / metresPerUnit;
  return (
    <div className="flex max-w-xl flex-col gap-1">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full rounded-lg bg-kumo-tint text-kumo-link" role="img" aria-label={t("trackLabel", { count: track.length })}>
        <polyline points={track.map((one) => `${x(one).toFixed(1)},${y(one).toFixed(1)}`).join(" ")} fill="none" stroke="currentColor" strokeWidth={2} strokeLinejoin="round" />
        <circle cx={x(track[0])} cy={y(track[0])} r={4} stroke="currentColor" strokeWidth={2} className="fill-kumo-base" />
        {track.length > 0 ? (
          <circle cx={x(track[track.length - 1])} cy={y(track[track.length - 1])} r={6} fill="currentColor" strokeWidth={2} className="stroke-kumo-base" />
        ) : null}
        {shots.map((one) => (
          <rect
            key={one.id}
            role="link"
            tabIndex={0}
            aria-label={t("trackShot", { at: format.dateTime(new Date(one.at), { dateStyle: "short", timeStyle: "short" }) })}
            x={x(one) - SHOT_SIZE / 2}
            y={y(one) - SHOT_SIZE / 2}
            width={SHOT_SIZE}
            height={SHOT_SIZE}
            rx={2}
            strokeWidth={2}
            className="cursor-pointer fill-kumo-base stroke-current text-kumo-warning focus-visible:outline-none"
            onClick={() => router.push(`/captures/${one.id}`)}
            onKeyDown={(event) => (event.key === "Enter" ? router.push(`/captures/${one.id}`) : undefined)}
          >
            <title>{t("trackShot", { at: format.dateTime(new Date(one.at), { dateStyle: "short", timeStyle: "short" }) })}</title>
          </rect>
        ))}
        <line x1={PAD} x2={PAD + barW} y1={H - 10} y2={H - 10} stroke="currentColor" strokeWidth={2} className="text-kumo-default" />
        <text x={PAD + barW + 6} y={H - 6} fill="currentColor" className="text-xs text-kumo-subtle tabular-nums">
          {barM >= 1000 ? `${barM / 1000} km` : `${barM} m`}
        </text>
      </svg>
      {link}
    </div>
  );
}
