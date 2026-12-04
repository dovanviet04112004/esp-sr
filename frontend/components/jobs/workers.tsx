"use client";

import { CpuIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { AsideCard } from "@/components/ui/page";
import { StatePill } from "@/components/ui/pill";
import { api } from "@/lib/api";

export interface Worker {
  name: string;
  gpu: boolean;
  commit: string;
  goals: number;
  live: boolean;
  beatAt: string;
}

const kRereadMs = 5_000;
const kCommitShown = 8;
export const WORKERS_KEY = ["jobs", "workers"] as const;

/** The machines reporting now, read again every few seconds; jobs and chains wait for one of them. */
export function useLiveWorkers(): Worker[] | undefined {
  const workers = useQuery({ queryKey: WORKERS_KEY, queryFn: () => api<Worker[]>("/jobs/workers"), refetchInterval: kRereadMs });
  return workers.data?.filter((one) => one.live);
}

/** The right column's card of live workers, a thing to know before running anything (KEHOACH 10.12). */
export function WorkersCard({ live }: { live: Worker[] | undefined }) {
  const t = useTranslations("jobs");
  return (
    <AsideCard title={t("workersTitle")}>
      {live === undefined ? null : live.length === 0 ? (
        <p className="m-0 text-kumo-subtle">{t("workersNone")}</p>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0">
          {live.map((one) => (
            <li key={one.name} className="flex items-center gap-3 border-b border-kumo-hairline py-2 last:border-0">
              <CpuIcon size={16} className="shrink-0 text-kumo-subtle" aria-hidden />
              <span className="min-w-0 flex-1 truncate">
                <span className="font-medium">{one.name}</span>
                <span className="ms-2 font-mono text-sm text-kumo-subtle">{one.commit.slice(0, kCommitShown)}</span>
              </span>
              <StatePill tone={one.gpu ? "good" : "idle"}>{one.gpu ? t("gpu") : t("cpu")}</StatePill>
            </li>
          ))}
        </ul>
      )}
    </AsideCard>
  );
}
