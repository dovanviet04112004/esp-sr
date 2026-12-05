"use client";

import { Button, cn } from "@cloudflare/kumo";
import { MicrophoneIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { SPEAKER_KEYS, type SampleCounts, type WorkRow } from "@/components/samples/shared";
import { PageHeader } from "@/components/ui/page";
import { Link, usePathname, useRouter } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { SAMPLE_KEYS, type Page } from "@/lib/socket";

const TILES = [
  { href: "/record", key: "work" },
  { href: "/samples/review", key: "review" },
  { href: "/samples", key: "all" },
  { href: "/speakers", key: "people" },
] as const;

/** The head of every Thu mẫu page: the section's title, this tab's line, Giao thu, and the four tabs as large tiles,
 *  each with its number and the open one lit, where a corner bar was too small to hit (KEHOACH 10.12). */
export function RecordingHead({ lead, actions }: { lead: string; actions?: ReactNode }) {
  const t = useTranslations("recordingTabs");
  const router = useRouter();
  const here = usePathname();
  const works = useQuery({ queryKey: SAMPLE_KEYS.works("open=true&count"), queryFn: () => api<Page<WorkRow>>("/recording/work?open=true&take=1") });
  const samples = useQuery({ queryKey: SAMPLE_KEYS.counts(""), queryFn: () => api<SampleCounts>("/samples/counts") });
  const people = useQuery({ queryKey: SPEAKER_KEYS.counts, queryFn: () => api<{ all: number }>("/speakers/counts") });
  const numbers: Record<(typeof TILES)[number]["key"], number | undefined> = {
    work: works.data?.total,
    review: samples.data?.REVIEW,
    all: samples.data?.all,
    people: people.data?.all,
  };
  return (
    <>
      <PageHeader
        title={t("title")}
        description={lead}
        actions={
          <>
            {actions}
            <Button variant="primary" icon={MicrophoneIcon} onClick={() => router.push("/record/give")}>
              {t("give")}
            </Button>
          </>
        }
      />
      <nav aria-label={t("label")} className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {TILES.map((tile) => {
          const on = here === tile.href;
          const value = numbers[tile.key];
          const waiting = tile.key === "review" && value !== undefined && value > 0;
          return (
            <Link
              key={tile.href}
              href={tile.href}
              aria-current={on ? "page" : undefined}
              className={cn(
                "flex min-h-18 flex-col justify-center gap-1 rounded-xl bg-kumo-base px-4 py-3 focus-visible:outline-2 focus-visible:outline-kumo-focus",
                on ? "ring-2 ring-kumo-brand" : "ring-1 ring-kumo-line hover:bg-kumo-tint",
              )}
            >
              <span className={cn("text-sm font-medium", on ? "text-kumo-link" : "text-kumo-subtle")}>{t(tile.key)}</span>
              <span className={cn("text-base font-semibold tabular-nums sm:text-lg", waiting && "text-kumo-warning")}>
                {value === undefined ? "…" : t(`${tile.key}Count`, { count: value })}
              </span>
            </Link>
          );
        })}
      </nav>
    </>
  );
}
