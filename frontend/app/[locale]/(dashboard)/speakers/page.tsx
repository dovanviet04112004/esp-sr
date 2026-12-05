"use client";

import { Banner, Button, cn, Input, LayerDialog, Select, Textarea } from "@cloudflare/kumo";
import { PlusIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { Suspense, useEffect, useState } from "react";

import { consentBody, ConsentFields, consentReady, emptyConsent, type ConsentDraft } from "@/components/samples/consent-fields";
import {
  CONSENT_STATES,
  ConsentPill,
  GENDERS,
  localDay,
  REGIONS,
  SPEAKER_KEYS,
  useVoice,
  type ConsentState,
  type Gender,
  type Region,
  type SpeakerDetail,
  type SpeakerRow,
} from "@/components/samples/shared";
import { DataTable, type Column } from "@/components/tables/data-table";
import { FilterBar, useSettled } from "@/components/ui/filter-bar";
import { shownInline, useNotify } from "@/components/ui/notify";
import { useOptional } from "@/components/ui/optional";
import { RecordingHead } from "@/components/recording/recording-tabs";
import { AsideCard, PageLayout } from "@/components/ui/page";
import { SkeletonLine } from "@/components/ui/skeleton";
import { useRouter } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { useFault } from "@/lib/fault";
import type { Page } from "@/lib/socket";
import { useUrlState } from "@/lib/url-state";

const kPage = 50;
const DEFAULTS = { q: "", consent: "", gender: "", region: "" };
const NONE = "";

function SpeakersList() {
  const t = useTranslations("speakers");
  const router = useRouter();
  const [url, setUrl] = useUrlState(DEFAULTS);
  const [typed, setTyped] = useState(url.q);
  const settled = useSettled(typed.trim());
  const [adding, setAdding] = useState(false);
  const voice = useVoice();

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
        actions={
          <Button variant="secondary" icon={PlusIcon} onClick={() => setAdding(true)}>
            {t("add")}
          </Button>
        }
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
          rowHref={(row) => `/speakers/${row.id}`}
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
      {adding ? <AddSpeaker onClose={() => setAdding(false)} onMade={(id) => router.push(`/speakers/${id}`)} /> : null}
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

/** A person in the registry with the consent they signed; the code is given by the api (KEHOACH 1.4). */
function AddSpeaker({ onClose, onMade }: { onClose: () => void; onMade: (id: string) => void }) {
  const t = useTranslations("speakers");
  const common = useTranslations("common");
  const cache = useQueryClient();
  const notify = useNotify();
  const faultOf = useFault();
  const optional = useOptional();
  const [name, setName] = useState("");
  const [gender, setGender] = useState<Gender | typeof NONE>(NONE);
  const [region, setRegion] = useState<Region | typeof NONE>(NONE);
  const [birthYear, setBirthYear] = useState("");
  const [note, setNote] = useState("");
  const [consent, setConsent] = useState<ConsentDraft>(() => emptyConsent(localDay()));
  const make = useMutation({
    mutationFn: () =>
      api<SpeakerDetail>("/speakers", {
        method: "POST",
        json: {
          name: name.trim(),
          ...(gender ? { gender } : {}),
          ...(region ? { region } : {}),
          ...(birthYear ? { birthYear: Number(birthYear) } : {}),
          ...(note.trim() ? { note: note.trim() } : {}),
          consent: consentBody(consent),
        },
      }),
    onSuccess: (made) => {
      void cache.invalidateQueries({ queryKey: SPEAKER_KEYS.all });
      notify.done(t("addedOne", { code: made.code }));
      onMade(made.id);
    },
    onError: shownInline,
  });
  const ready = name.trim() !== "" && consentReady(consent) && (birthYear === "" || /^\d{4}$/.test(birthYear));
  return (
    <LayerDialog.Root open onOpenChange={(open) => (open ? null : onClose())} dismissDisabled={make.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("addTitle")}</LayerDialog.Title>
        <LayerDialog.Description>{t("addLead")}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            <Input label={t("name")} value={name} onChange={(event) => setName(event.target.value)} />
            <div className="grid gap-4 sm:grid-cols-3 sm:items-start">
              <Select
                label={optional(t("gender"))}
                value={gender}
                onValueChange={(next) => setGender((next as Gender | null) ?? NONE)}
                items={{ [NONE]: t("regionNone"), ...Object.fromEntries(GENDERS.map((one) => [one, t(`gender_${one}`)])) }}
                className="w-full"
              />
              <Select
                label={optional(t("region"))}
                value={region}
                onValueChange={(next) => setRegion((next as Region | null) ?? NONE)}
                items={{ [NONE]: t("regionNone"), ...Object.fromEntries(REGIONS.map((one) => [one, t(`region_${one}`)])) }}
                className="w-full"
              />
              <Input label={optional(t("birthYear"))} inputMode="numeric" value={birthYear} onChange={(event) => setBirthYear(event.target.value.replace(/\D/g, "").slice(0, 4))} />
            </div>
            <Textarea label={optional(t("note"))} rows={2} value={note} onChange={(event) => setNote(event.target.value)} />
            <h3 className="m-0 text-sm font-semibold">{t("consentTitle")}</h3>
            <ConsentFields draft={consent} onChange={setConsent} />
            {make.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(make.error)} /> : null}
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary loading={make.isPending} disabled={!ready} onClick={() => make.mutate()}>
            {t("add")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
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
