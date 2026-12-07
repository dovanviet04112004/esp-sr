"use client";

import { cn } from "@cloudflare/kumo";
import { ProhibitIcon, TrashIcon } from "@phosphor-icons/react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { Suspense, useEffect, useState } from "react";

import {
  CONSENT_STATES,
  ConsentPill,
  GENDERS,
  REGIONS,
  SPEAKER_KEYS,
  useVoice,
  type ConsentState,
  type Gender,
  type Region,
  type SpeakerRow,
} from "@/components/samples/shared";
import { BatchButton } from "@/components/tables/batch";
import { DataTable, type Column } from "@/components/tables/data-table";
import { FilterBar, useSettled } from "@/components/ui/filter-bar";
import { RecordingHead } from "@/components/recording/recording-tabs";
import { SpeakerDialog } from "@/components/speakers/speaker-panel";
import { AsideCard, PageLayout } from "@/components/ui/page";
import { SkeletonLine } from "@/components/ui/skeleton";
import { api } from "@/lib/api";
import { useSession } from "@/lib/auth";
import { SAMPLE_KEYS, type Page } from "@/lib/socket";
import { useUrlState } from "@/lib/url-state";

const kPage = 50;
const DEFAULTS = { q: "", consent: "", gender: "", region: "", person: "" };

function SpeakersList() {
  const t = useTranslations("speakers");
  const [url, setUrl] = useUrlState(DEFAULTS);
  const [typed, setTyped] = useState(url.q);
  const settled = useSettled(typed.trim());
  const voice = useVoice();
  const { user } = useSession();
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    if (settled !== url.q) {
      setUrl({ q: settled });
    }
  }, [settled, url.q, setUrl]);

  const filter = new URLSearchParams();
  if (url.q) {
    filter.set("search", url.q);
  }
  if (url.consent) {
    filter.set("consent", url.consent);
  }
  if (url.gender) {
    filter.set("gender", url.gender);
  }
  if (url.region) {
    filter.set("region", url.region);
  }
  const key = filter.toString();
  const speakers = useInfiniteQuery({
    queryKey: SPEAKER_KEYS.list(key),
    initialPageParam: 0,
    queryFn: ({ pageParam }) => {
      const query = new URLSearchParams(key);
      query.set("skip", String(pageParam));
      query.set("take", String(kPage));
      return api<Page<SpeakerRow>>(`/speakers?${query.toString()}`);
    },
    getNextPageParam: (last, pages) => {
      const shown = pages.reduce((sum, one) => sum + one.rows.length, 0);
      return shown < last.total ? shown : undefined;
    },
  });
  const counts = useQuery({ queryKey: SPEAKER_KEYS.counts, queryFn: () => api<SpeakerCounts>("/speakers/counts") });
  const rows = speakers.data?.pages.flatMap((page) => page.rows);
  const first = speakers.data?.pages[0];
  const tally = counts.data;
  const filtered = url.q !== "" || url.consent !== "" || url.gender !== "" || url.region !== "";

  const columns: Column<SpeakerRow>[] = [
    {
      id: "speaker",
      header: t("speaker"),
      priority: 1,
      card: (row) => row.name ?? row.code,
      cell: (row) => (
        <span className="flex min-w-0 flex-col">
          <span className={row.name ? "truncate font-medium" : "truncate text-kumo-subtle"}>{row.name ?? t("erasedName")}</span>
          <span className="truncate font-mono text-sm text-kumo-subtle">{row.code}</span>
        </span>
      ),
    },
    { id: "consent", header: t("consent"), priority: 1, cell: (row) => <ConsentPill state={row.consent} /> },
    { id: "voice", header: t("voice"), priority: 2, cell: (row) => voice(row) || "—" },
    {
      id: "samples",
      header: t("samples"),
      priority: 2,
      numeric: true,
      cell: (row) => <span className="whitespace-nowrap tabular-nums">{t("samplesOf", { accepted: row.accepted, total: row.samples })}</span>,
    },
    { id: "born", header: t("birthYear"), priority: 3, numeric: true, cell: (row) => row.birthYear ?? "—" },
  ];

  return (
    <>
      <RecordingHead
        lead={t("lead")}
      />
      <PageLayout
        aside={
          <AsideCard title={t("balanceTitle")}>
            {!tally ? (
              <SkeletonLine minWidth={40} maxWidth={80} />
            ) : (
              <div className="flex flex-col gap-4">
                <Balance
                  rows={GENDERS.map((one) => ({ key: one, label: t(`gender_${one}`), count: tally.gender[one], picked: url.gender === one }))}
                  onPick={(key) => setUrl({ gender: url.gender === key ? "" : key })}
                />
                <Balance
                  rows={REGIONS.map((one) => ({ key: one, label: t(`regionOf_${one}`), count: tally.region[one], picked: url.region === one }))}
                  onPick={(key) => setUrl({ region: url.region === key ? "" : key })}
                />
                <p className="m-0 text-sm text-pretty text-kumo-subtle">
                  {t("balanceHint", { gender: tally.gender.unknown, region: tally.region.unknown })}
                </p>
              </div>
            )}
          </AsideCard>
        }
      >
        <FilterBar
          search={{ value: typed, onChange: setTyped, placeholder: t("searchHint") }}
          filters={[
            {
              key: "consent",
              label: t("consent"),
              value: url.consent,
              onChange: (next) => setUrl({ consent: next }),
              items: { "": t("consentAll"), ...Object.fromEntries(CONSENT_STATES.map((state) => [state, t(`consent_${state}`)])) },
              counts: tally ? { "": tally.all, ...Object.fromEntries(CONSENT_STATES.map((state) => [state, tally[state]])) } : undefined,
            },
            {
              key: "gender",
              label: t("gender"),
              value: url.gender,
              onChange: (next) => setUrl({ gender: next }),
              items: { "": t("genderAll"), ...Object.fromEntries(GENDERS.map((one) => [one, t(`gender_${one}`)])) },
              counts: tally ? { ...tally.gender, "": tally.all } : undefined,
            },
            {
              key: "region",
              label: t("region"),
              value: url.region,
              onChange: (next) => setUrl({ region: next }),
              items: { "": t("regionAll"), ...Object.fromEntries(REGIONS.map((one) => [one, t(`regionOf_${one}`)])) },
              counts: tally ? { ...tally.region, "": tally.all } : undefined,
            },
          ]}
        />
        <DataTable
          id="speakers"
          columns={columns}
          rows={rows}
          keyOf={(row) => row.id}
          pending={speakers.isPending}
          failed={speakers.isError}
          onRetry={() => void speakers.refetch()}
          empty={filtered ? t("noMatch") : t("empty")}
          emptyHint={filtered ? t("noMatchHint") : t("emptyHint")}
          cardLead="speaker"
          cardTrailing="consent"
          onRowClick={(row) => setUrl({ person: row.id })}
          selectable
          chosen={chosen}
          onChosenChange={setChosen}
          bulk={(picked) => {
            const holding = picked.filter((row) => row.consent === "VALID" || row.consent === "EXPIRED").map((row) => row.id);
            const voices = picked.filter((row) => row.erasedAt === null).map((row) => row.id);
            const done = () => setChosen(new Set());
            return (
              <>
                {holding.length > 0 ? (
                  <BatchButton
                    path="/speakers/revoke-many"
                    ids={holding}
                    icon={ProhibitIcon}
                    label={t("revokeMany", { count: holding.length })}
                    confirm={{ title: t("revokeManyTitle", { count: holding.length }), warn: t("revokeManyWarn"), action: t("revokeMany", { count: holding.length }) }}
                    invalidate={[SPEAKER_KEYS.all, SAMPLE_KEYS.all]}
                    said={(count) => t("revokedMany", { count })}
                    onDone={done}
                  />
                ) : null}
                {user?.role === "ADMIN" && voices.length > 0 ? (
                  <BatchButton
                    path="/speakers/erase-many"
                    desk
                    ids={voices}
                    variant="secondary-destructive"
                    icon={TrashIcon}
                    label={t("eraseMany", { count: voices.length })}
                    confirm={{ title: t("eraseManyTitle", { count: voices.length }), warn: t("eraseManyWarn"), action: t("eraseMany", { count: voices.length }) }}
                    invalidate={[SPEAKER_KEYS.all, SAMPLE_KEYS.all]}
                    said={(count) => t("erasedMany", { count })}
                    onDone={done}
                  />
                ) : null}
              </>
            );
          }}
          paging={
            first
              ? {
                  shown: rows?.length ?? 0,
                  total: first.total,
                  exact: first.totalIsExact,
                  onMore: speakers.hasNextPage ? () => void speakers.fetchNextPage() : undefined,
                  loading: speakers.isFetchingNextPage,
                }
              : undefined
          }
        />
      </PageLayout>
      {url.person ? <SpeakerDialog id={url.person} onClose={() => setUrl({ person: "" })} /> : null}
    </>
  );
}

interface SpeakerCounts extends Record<ConsentState | "all", number> {
  gender: Record<Gender | "unknown", number>;
  region: Record<Region | "unknown", number>;
}

// One bar a voice or region, the longest full; pressing one filters the list to it, pressing it again lets go.
function Balance({ rows, onPick }: { rows: { key: string; label: string; count: number; picked: boolean }[]; onPick: (key: string) => void }) {
  const most = Math.max(1, ...rows.map((one) => one.count));
  return (
    <ul className="m-0 flex list-none flex-col gap-1 p-0">
      {rows.map((one) => (
        <li key={one.key}>
          <button
            type="button"
            aria-pressed={one.picked}
            onClick={() => onPick(one.key)}
            className={cn("flex w-full flex-col gap-1 rounded-md px-2 py-1.5 text-start hover:bg-kumo-tint pointer-coarse:py-2.5", one.picked && "bg-kumo-tint")}
          >
            <span className="flex justify-between gap-2 text-sm">
              <span>{one.label}</span>
              <span className="tabular-nums">{one.count}</span>
            </span>
            <span className="h-1.5 w-full overflow-hidden rounded-full bg-kumo-recessed">
              <span className="block h-full rounded-full bg-kumo-brand" style={{ width: `${(one.count / most) * 100}%` }} />
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** The people who read samples, each with a spk_NNN code and the state of their consent (KEHOACH 1.4, 10.12). */
export default function SpeakersPage() {
  return (
    <Suspense>
      <SpeakersList />
    </Suspense>
  );
}
