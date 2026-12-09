"use client";

import { type Icon, MapPinIcon, MotorcycleIcon, PathIcon, PersonSimpleRunIcon, PersonSimpleWalkIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";

import { Failed } from "@/components/ui/failed";
import { SkeletonLine } from "@/components/ui/skeleton";
import { api } from "@/lib/api";

const kHours = 24;
// Track files come every few minutes, with no socket news of their own: a minute keeps the list close.
const kRefreshMs = 60_000;
const kMetresPerKm = 1000;
const kSecondsPerMinute = 60;
const kSecondsPerHour = 3600;

type LegKind = "STOP" | "WALK" | "RUN" | "RIDE" | "MOVE";

interface Leg {
  kind: LegKind;
  from: string;
  to: string;
  seconds: number;
  metres: number;
  captures: number;
  latE7: number;
  lonE7: number;
  accuracyDm: number | null;
  link: string;
}

interface JourneyView {
  from: string;
  to: string;
  points: number;
  legs: Leg[];
}

const kIcons: Record<LegKind, Icon> = {
  STOP: MapPinIcon,
  WALK: PersonSimpleWalkIcon,
  RUN: PersonSimpleRunIcon,
  RIDE: MotorcycleIcon,
  MOVE: PathIcon,
};

/** The board's legs over the last day, newest first; each opens Google Maps only when clicked (KEHOACH 3.20). */
export function Journey({ deviceId }: { deviceId: string }) {
  const t = useTranslations("devices");
  const format = useFormatter();
  const journey = useQuery({
    queryKey: ["devices", deviceId, "journey", kHours],
    queryFn: () => api<JourneyView>(`/devices/${deviceId}/journey?hours=${kHours}`),
    refetchInterval: kRefreshMs,
  });
  const today = new Date().toDateString();
  const clock = (at: string) => {
    const when = new Date(at);
    return when.toDateString() === today
      ? format.dateTime(when, { hour: "2-digit", minute: "2-digit" })
      : format.dateTime(when, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  };
  const unit = (value: number, name: string, digits: number) =>
    format.number(value, { style: "unit", unit: name, unitDisplay: "long", maximumFractionDigits: digits });
  const span = (seconds: number) =>
    seconds < 2 * kSecondsPerMinute
      ? unit(seconds, "second", 0)
      : seconds < 2 * kSecondsPerHour
        ? unit(Math.round(seconds / kSecondsPerMinute), "minute", 0)
        : unit(seconds / kSecondsPerHour, "hour", 1);
  const distance = (metres: number) =>
    metres >= kMetresPerKm
      ? format.number(metres / kMetresPerKm, { style: "unit", unit: "kilometer", maximumFractionDigits: 1 })
      : format.number(metres, { style: "unit", unit: "meter", maximumFractionDigits: 0 });
  return (
    <div className="mt-4 flex flex-col gap-3 border-t border-kumo-line pt-4">
      <div>
        <p className="m-0 font-medium">{t("journeyTitle")}</p>
        <p className="m-0 text-sm text-kumo-subtle">{t("journeyHint")}</p>
      </div>
      {journey.isPending ? (
        <SkeletonLine />
      ) : journey.isError ? (
        <Failed error={journey.error} onRetry={() => void journey.refetch()} />
      ) : journey.data.legs.length === 0 ? (
        <p className="m-0 text-sm text-kumo-subtle">{t("journeyNone")}</p>
      ) : (
        <ul className="m-0 flex list-none flex-col divide-y divide-kumo-hairline p-0">
          {journey.data.legs.map((leg) => {
            const LegIcon = kIcons[leg.kind];
            return (
              <li key={`${leg.kind}-${leg.from}`} className="flex items-start gap-3 py-2">
                <LegIcon size={20} className="mt-0.5 shrink-0 text-kumo-subtle" />
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="font-medium">
                    {t("legKind", { kind: leg.kind })}
                    {leg.kind === "STOP" ? null : <span className="tabular-nums">{` · ${distance(leg.metres)}`}</span>}
                  </span>
                  <span className="text-sm text-kumo-subtle tabular-nums">
                    {t("legWhen", { from: clock(leg.from), to: clock(leg.to), span: span(leg.seconds) })}
                    {leg.captures > 0 ? ` · ${t("legCaptures", { count: leg.captures })}` : null}
                  </span>
                </div>
                <a href={leg.link} target="_blank" rel="noreferrer" className="shrink-0 py-1 text-sm text-kumo-link hover:underline">
                  {t("legMap")}
                </a>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
