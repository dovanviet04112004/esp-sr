"use client";

import { Banner, Button, Checkbox, Input, LayerDialog, Radio, Select, Textarea } from "@cloudflare/kumo";
import { CheckSquareIcon, DownloadSimpleIcon, MicrophoneIcon, PlusIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { Suspense, useEffect, useState } from "react";

import { useCommandSets } from "@/components/commands/send-set";
import { CHIP_NAME, useDeviceColumns } from "@/components/devices/shared";
import { useCrumb } from "@/components/nav/breadcrumb";
import { StylePicker, TakesPicker, useSampleWords, type PhraseRow, type SampleStyle, type WorkRow } from "@/components/samples/shared";
import { useWorkSize } from "@/components/speakers/board-work";
import { DataTable, type Column } from "@/components/tables/data-table";
import { FilterBar, useSettled } from "@/components/ui/filter-bar";
import { BottomBar } from "@/components/ui/bottom-bar";
import { shownInline, useNotify } from "@/components/ui/notify";
import { AsideCard, PageHeader, PageLayout } from "@/components/ui/page";
import { StatePill } from "@/components/ui/pill";
import { SkeletonLine } from "@/components/ui/skeleton";
import { Link, useRouter } from "@/i18n/navigation";
import { api, ApiError } from "@/lib/api";
import { useFault } from "@/lib/fault";
import { SAMPLE_KEYS, useDeviceCounts, type DeviceRow, type Page } from "@/lib/socket";
import { useUrlState } from "@/lib/url-state";

const kPage = 50;
// The api's BATCH_MAX boards a work goes to at once, and its largest page.
const kBatchMax = 500;
const kPageMax = 200;
const kSecondsPerMinute = 60;
const DEFAULTS = { q: "", show: "", project: "", chip: "", device: "" };
const PHRASES = ["ALL", "WAKE", "COMMAND"] as const;
type Phrases = (typeof PHRASES)[number];

interface GivenBoard {
  deviceId: string;
  name: string | null;
  reason: string | null;
  replaces: boolean;
  people: number;
}

interface Given {
  phrases: number;
  wake: number;
  commands: number;
  near: number;
  styles: SampleStyle[];
  takes: number;
  perPerson: number;
  perPersonSeconds: number;
  examples: { wake: string[]; commands: string[]; near: string[]; wakeWithoutNear: string[] };
  boards: GivenBoard[];
  given: number;
  replaced: number;
  skipped: number;
}

interface Work {
  phrases: Phrases;
  styles: SampleStyle[];
  takes: number;
  /** The wake words of the work, each with its own look-alikes; null for every wake word in use. */
  wakeIds: string[] | null;
}

/** The body of a work request: a narrowed list of wake words travels only when it names some (KEHOACH 10.7). */
function bodyOf(work: Work): { phrases: Phrases; wakeIds?: string[] } {
  return work.wakeIds === null ? { phrases: work.phrases } : { phrases: work.phrases, wakeIds: work.wakeIds };
}

/** The wake phrases in use, each with how many look-alikes it has. */
function useActiveWakes() {
  return useQuery({ queryKey: ["phrases", "wakes", "active"], queryFn: () => api<Page<PhraseRow>>("/phrases?kind=WAKE&active=true&take=200") });
}

function countOf(given: Given, one: Phrases): number {
  return one === "WAKE" ? given.wake : one === "COMMAND" ? given.commands : given.phrases;
}

// Look-alikes of the wake word come with any work that has it, each read once (KEHOACH 10.7).
function nearOf(given: Given, one: Phrases): number {
  return one !== "COMMAND" && given.wake > 0 ? given.near : 0;
}

function filterOf(url: typeof DEFAULTS): URLSearchParams {
  const filter = new URLSearchParams({ recording: "true" });
  if (url.q) {
    filter.set("search", url.q);
  }
  if (url.show) {
    filter.set("show", url.show);
  }
  if (url.project) {
    filter.set("project", url.project);
  }
  if (url.chip) {
    filter.set("chip", url.chip);
  }
  return filter;
}

async function pageOf(filter: string, skip: number, take: number): Promise<Page<DeviceRow>> {
  const query = new URLSearchParams(filter);
  query.set("skip", String(skip));
  query.set("take", String(take));
  return api<Page<DeviceRow>>(`/devices?${query.toString()}`);
}

// Every board the filter matches, up to what one work may go to.
async function everyMatching(filter: string): Promise<string[]> {
  const ids: string[] = [];
  for (let skip = 0; ids.length < kBatchMax; skip += kPageMax) {
    const page = await pageOf(filter, skip, kPageMax);
    ids.push(...page.rows.map((one) => one.deviceId));
    if (page.rows.length < kPageMax || skip + kPageMax >= page.total) {
      break;
    }
  }
  return ids.slice(0, kBatchMax);
}

// The open work of the boards on screen, a page of the api at a time.
async function openWorkOf(ids: string[]): Promise<Map<string, WorkRow>> {
  const held = new Map<string, WorkRow>();
  for (let at = 0; at < ids.length; at += kPageMax) {
    const part = ids.slice(at, at + kPageMax);
    const page = await api<Page<WorkRow>>(`/recording/work?open=true&take=${part.length}&deviceIds=${part.map(encodeURIComponent).join(",")}`);
    page.rows.forEach((one) => held.set(one.device.deviceId, one));
  }
  return held;
}

/** Giao thu (KEHOACH 10.7): pick many boards that record, then what each person who signs up on them reads. */
function GiveWork() {
  const t = useTranslations("give");
  const devicesT = useTranslations("devices");
  const size = useWorkSize();
  const [url, setUrl] = useUrlState(DEFAULTS);
  const [typed, setTyped] = useState(url.q);
  const settled = useSettled(typed.trim());
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(url.device ? [url.device] : []));
  const [everyOne, setEveryOne] = useState(false);
  const [picking, setPicking] = useState(false);
  const [phrases, setPhrases] = useState<Phrases>("ALL");
  const [wakes, setWakes] = useState<ReadonlySet<string> | null>(null);
  const [styles, setStyles] = useState<SampleStyle[] | null>(null);
  const [takes, setTakes] = useState<number | null>(null);
  const [confirming, setConfirming] = useState(false);
  // No wake word ticked leaves the commands alone: an empty list would mean every wake word to the api.
  const wakeIds = wakes === null ? null : [...wakes].sort();
  const noWake = wakeIds !== null && wakeIds.length === 0;
  const preview = useQuery({
    queryKey: ["recording", "work-preview", wakeIds?.join(",") ?? "all"],
    retry: false,
    placeholderData: (previous) => previous,
    queryFn: () =>
      api<Given>("/recording/work", {
        method: "POST",
        json: { deviceIds: [], dryRun: true, ...(noWake ? { phrases: "COMMAND" } : { phrases: "ALL", ...(wakeIds ? { wakeIds } : {}) }) },
      }),
  });
  const seen = preview.data;
  const work: Work = {
    phrases: noWake && phrases === "ALL" ? "COMMAND" : phrases,
    styles: styles ?? seen?.styles ?? [],
    takes: takes ?? seen?.takes ?? 1,
    wakeIds: noWake ? null : wakeIds,
  };
  const ready = seen !== undefined && countOf(seen, phrases) > 0 && work.styles.length > 0;
  const counts = useDeviceCounts();
  useCrumb(t("crumb"));

  useEffect(() => {
    if (settled !== url.q) {
      setUrl({ q: settled });
    }
  }, [settled, url.q, setUrl]);

  const key = filterOf(url).toString();
  const devices = useInfiniteQuery({
    queryKey: ["devices", "list", `${key}&give`],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => pageOf(key, pageParam, kPage),
    getNextPageParam: (last, pages) => {
      const shown = pages.reduce((sum, one) => sum + one.rows.length, 0);
      return shown < last.total ? shown : undefined;
    },
  });
  const rows = devices.data?.pages.flatMap((page) => page.rows);
  const first = devices.data?.pages[0];
  const ids = (rows ?? []).map((one) => one.deviceId);
  const works = useQuery({
    queryKey: SAMPLE_KEYS.works(`open=true&deviceIds=${ids.join(",")}`),
    enabled: ids.length > 0,
    queryFn: () => openWorkOf(ids),
  });
  const columns = useDeviceColumns(true).filter((one) => ["device", "state", "chip", "owner"].includes(one.id));
  const workColumn: Column<DeviceRow> = {
    id: "work",
    header: t("colWork"),
    priority: 1,
    card: (row) => {
      const open = works.data?.get(row.deviceId);
      return !row.owner ? t("noOwner") : open ? t("hasWork", { count: open.people }) : works.data ? t("noWork") : "…";
    },
    cell: (row) => {
      const open = works.data?.get(row.deviceId);
      if (!row.owner) {
        return <span className="text-kumo-warning">{t("noOwner")}</span>;
      }
      return open ? (
        <span className="flex min-w-0 flex-col">
          <StatePill tone="waiting">{t("hasWork", { count: open.people })}</StatePill>
          <span className="truncate text-sm text-kumo-subtle">{size(open)}</span>
        </span>
      ) : (
        <span className="text-kumo-subtle">{works.data ? t("noWork") : "…"}</span>
      );
    },
  };
  const filtered = url.q !== "" || url.show !== "" || url.project !== "" || url.chip !== "";
  const total = first?.total ?? 0;
  const loadedAll = rows !== undefined && rows.length >= total;
  const allLoadedChosen = rows !== undefined && rows.length > 0 && rows.every((one) => chosen.has(one.deviceId));

  const chooseEvery = async () => {
    setPicking(true);
    try {
      setChosen(new Set(await everyMatching(key)));
      setEveryOne(true);
    } finally {
      setPicking(false);
    }
  };

  return (
    <>
      <PageHeader title={t("title")} description={t("lead")} />
      <PageLayout
        aside={
          <WhatToRecord
            preview={preview}
            work={work}
            wakes={wakes}
            onWakes={setWakes}
            onPhrases={setPhrases}
            onStyles={setStyles}
            onTakes={setTakes}
          />
        }
      >
        <FilterBar
          search={{ value: typed, onChange: setTyped, placeholder: devicesT("searchHint") }}
          filters={[
            {
              key: "show",
              label: devicesT("colState"),
              value: url.show,
              onChange: (next) => setUrl({ show: next }),
              items: { "": devicesT("showAll"), online: devicesT("online"), offline: devicesT("offline") },
            },
            {
              key: "project",
              label: devicesT("project"),
              value: url.project,
              onChange: (next) => setUrl({ project: next }),
              items: { "": devicesT("projectAll"), ...Object.fromEntries((counts.data?.projects ?? []).map((one) => [one.id, one.name])) },
              searchable: true,
            },
            { key: "chip", label: devicesT("chip"), value: url.chip, onChange: (next) => setUrl({ chip: next }), items: { "": devicesT("chipAll"), ...CHIP_NAME } },
          ]}
        />
        {allLoadedChosen && !loadedAll && !everyOne ? (
          <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg bg-kumo-tint px-3 py-2 text-sm">
            <span>{t("chosenLoaded", { count: chosen.size })}</span>
            <Button variant="ghost" size="sm" icon={CheckSquareIcon} loading={picking} onClick={() => void chooseEvery()}>
              {t("chooseEvery", { count: Math.min(total, kBatchMax) })}
            </Button>
          </div>
        ) : null}
        <DataTable
          id="give-boards"
          columns={[...columns.slice(0, 2), workColumn, ...columns.slice(2)]}
          rows={rows}
          keyOf={(row) => row.deviceId}
          pending={devices.isPending}
          failed={devices.isError}
          onRetry={() => void devices.refetch()}
          empty={filtered ? devicesT("noMatch") : t("empty")}
          emptyHint={filtered ? devicesT("noMatchHint") : t("emptyHint")}
          cardLead="device"
          cardTrailing="state"
          selectable
          chosen={chosen}
          onChosenChange={(next) => {
            setChosen(next);
            setEveryOne(false);
          }}
          chosenLabel={everyOne ? t("chosenEvery", { count: chosen.size }) : chosen.size > 0 ? t("chosen", { count: chosen.size }) : undefined}
          paging={
            first
              ? {
                  shown: rows?.length ?? 0,
                  total: first.total,
                  exact: first.totalIsExact,
                  onMore: devices.hasNextPage ? () => void devices.fetchNextPage() : undefined,
                  loading: devices.isFetchingNextPage,
                }
              : undefined
          }
        />
        {chosen.size === 0 ? <p className="mt-3 mb-0 text-sm text-pretty text-kumo-subtle">{t("pickHint")}</p> : null}
      </PageLayout>
      <BottomBar pinned className="justify-between">
        <span className="text-sm text-kumo-subtle tabular-nums">{chosen.size > 0 ? t("chosen", { count: chosen.size }) : t("nonePicked")}</span>
        <Button variant="primary" icon={MicrophoneIcon} disabled={!ready || chosen.size === 0} onClick={() => setConfirming(true)}>
          {t("giveTo", { count: chosen.size })}
        </Button>
      </BottomBar>
      {confirming ? <ConfirmGive deviceIds={[...chosen]} work={work} onClose={() => setConfirming(false)} /> : null}
    </>
  );
}

/** Thu gì: which phrases, read in which styles, how many takes, and what that asks of each person. */
function WhatToRecord({
  preview,
  work,
  wakes,
  onWakes,
  onPhrases,
  onStyles,
  onTakes,
}: {
  preview: UseQueryResult<Given>;
  work: Work;
  wakes: ReadonlySet<string> | null;
  onWakes: (next: ReadonlySet<string> | null) => void;
  onPhrases: (next: Phrases) => void;
  onStyles: (next: SampleStyle[]) => void;
  onTakes: (next: number) => void;
}) {
  const t = useTranslations("give");
  const words = useSampleWords();
  const faultOf = useFault();
  const cache = useQueryClient();
  const seen = preview.data;
  const count = seen ? countOf(seen, work.phrases) : 0;
  const near = seen && work.styles.length > 0 ? nearOf(seen, work.phrases) : 0;
  const total = count * work.styles.length * work.takes + near;
  const secondsPerTake = seen && seen.perPerson > 0 ? seen.perPersonSeconds / seen.perPerson : 0;
  const sample = (texts: string[], all: number) => texts.map((one) => `“${one}”`).join(", ") + (all > texts.length ? ", …" : "");
  const examplesOf = (given: Given, one: Phrases) =>
    one === "WAKE" ? sample(given.examples.wake, given.wake) : one === "COMMAND" ? sample(given.examples.commands, given.commands) : t("phrasesBoth");

  return (
    <AsideCard title={t("whatTitle")}>
      {preview.error instanceof ApiError && preview.error.code === "PHRASES_NONE" ? (
        <NoPhrases onDone={() => void preview.refetch()} />
      ) : preview.isError ? (
        <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(preview.error)} />
      ) : !seen ? (
        <div className="flex flex-col gap-3">
          {Array.from({ length: 4 }, (_, at) => (
            <SkeletonLine key={at} minWidth={40} maxWidth={90} />
          ))}
        </div>
      ) : (
        <div className="flex flex-col gap-5">
          <div className="flex flex-col gap-1">
            <Radio.Group legend={t("phrases")} value={work.phrases} onValueChange={(next) => onPhrases(next as Phrases)}>
              {PHRASES.map((one) => (
                <Radio.Item
                  key={one}
                  value={one}
                  disabled={countOf(seen, one) === 0}
                  label={`${t(`phrasesShort_${one}`)} · ${t("phrasesCount", { count: countOf(seen, one) })}`}
                />
              ))}
            </Radio.Group>
            <span className="truncate text-sm text-kumo-subtle">{examplesOf(seen, work.phrases)}</span>
          </div>
          {work.phrases !== "COMMAND" || wakes !== null ? (
            <WakePart
              chosen={wakes}
              onChosen={onWakes}
              onDone={() => {
                void cache.invalidateQueries({ queryKey: ["phrases"] });
                void preview.refetch();
              }}
            />
          ) : null}
          {seen.wake === 0 ? (
            <div className="flex flex-col gap-2 rounded-lg border border-kumo-hairline p-3">
              <span className="text-sm text-pretty text-kumo-subtle">{t("wakeNone")}</span>
              <WakeForm
                onDone={() => {
                  void cache.invalidateQueries({ queryKey: ["phrases"] });
                  void preview.refetch();
                }}
              />
            </div>
          ) : null}
          <StylePicker picked={work.styles} onChange={onStyles} />
          <TakesPicker takes={work.takes} onChange={onTakes} />
          <div className="flex flex-col gap-0.5 rounded-lg bg-kumo-tint px-3 py-2">
            <span className="font-medium tabular-nums">
              {t("eachShort", { total, minutes: Math.max(1, Math.round((total * secondsPerTake) / kSecondsPerMinute)) })}
            </span>
            <span className="text-sm text-pretty text-kumo-subtle tabular-nums">
              {t("eachSize", { phrases: count, styles: work.styles.length, takes: work.takes })}
              {near > 0 ? ` + ${t("eachNear", { count: near })}` : ""}
              {work.styles.length > 0 ? ` · ${work.styles.map((one) => words.style(one)).join(" → ")}` : ""}
            </span>
          </div>
          <p className="m-0 text-sm text-pretty text-kumo-subtle">{t("whoHint")}</p>
        </div>
      )}
    </AsideCard>
  );
}

/** The wake words of the work as a ticked list, all by default, each with its own look-alikes and a box to add more to it,
 *  one a line: a new word is recorded with its look-alikes without switching the others off (KEHOACH 10.7). */
function WakePart({ chosen, onChosen, onDone }: { chosen: ReadonlySet<string> | null; onChosen: (next: ReadonlySet<string> | null) => void; onDone: () => void }) {
  const t = useTranslations("give");
  const wakes = useActiveWakes();
  const rows = wakes.data?.rows ?? [];
  const [adding, setAdding] = useState<string | null>(null);
  if (rows.length === 0) {
    return null;
  }
  const on = (id: string) => chosen === null || chosen.has(id);
  const toggle = (id: string) => {
    const next = new Set(chosen ?? rows.map((one) => one.id));
    if (!next.delete(id)) {
      next.add(id);
    }
    onChosen(rows.every((one) => next.has(one.id)) ? null : next);
  };
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-kumo-hairline p-3">
      <span className="flex flex-col gap-0.5">
        <span className="font-medium">{t("wakePickTitle")}</span>
        <span className="text-sm text-pretty text-kumo-subtle">{t("wakePickHint")}</span>
      </span>
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {rows.map((one) => (
          <li key={one.id} className="flex flex-col gap-1">
            <div className="flex items-center gap-2">
              <Checkbox checked={on(one.id)} onCheckedChange={() => toggle(one.id)} aria-label={one.text} />
              <span className="min-w-0 flex-1 font-medium">{one.text}</span>
              <Button variant="ghost" size="sm" icon={PlusIcon} onClick={() => setAdding(adding === one.id ? null : one.id)}>
                {t("addNear")}
              </Button>
            </div>
            <span className={one.near === 0 ? "ps-6 text-sm text-pretty text-kumo-danger" : "ps-6 text-sm text-kumo-subtle"}>
              {one.near === 0 ? t("wakeNearMissing") : t("wakeNearCount", { count: one.near })}
            </span>
            {adding === one.id ? (
              <NearForm
                wake={one}
                onDone={() => {
                  setAdding(null);
                  onDone();
                }}
              />
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Look-alikes of one wake word, one a line, added to that word. */
function NearForm({ wake, onDone }: { wake: PhraseRow; onDone: () => void }) {
  const t = useTranslations("give");
  const notify = useNotify();
  const [text, setText] = useState("");
  const lines = text.split("\n").map((one) => one.trim()).filter(Boolean);
  const add = useMutation({
    mutationFn: () => api<{ added: number; kept: number }>("/phrases/many", { method: "POST", json: { kind: "WAKE_NEAR", wakeId: wake.id, texts: lines } }),
    onSuccess: (made) => {
      notify.done(t("nearAdded", { count: made.added }));
      setText("");
      onDone();
    },
    onError: notify.failed,
  });
  return (
    <form
      className="ms-7 flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (lines.length > 0) {
          add.mutate();
        }
      }}
    >
      <Textarea label={t("nearTextsFor", { wake: wake.text })} description={t("nearTextsHint")} rows={4} value={text} onChange={(event) => setText(event.target.value)} />
      <Button type="submit" variant="secondary" size="sm" icon={PlusIcon} className="self-start" loading={add.isPending} disabled={lines.length === 0}>
        {lines.length > 1 ? t("addNearMany", { count: lines.length }) : t("addNear")}
      </Button>
    </form>
  );
}

/** A wake phrase added from Giao thu itself, so wake work never needs a trip to Câu cần dạy. */
function WakeForm({ onDone }: { onDone: () => void }) {
  const t = useTranslations("give");
  const notify = useNotify();
  const [wake, setWake] = useState("");
  const add = useMutation({
    mutationFn: () => api<unknown>("/phrases", { method: "POST", json: { text: wake.trim(), kind: "WAKE" } }),
    onSuccess: () => {
      notify.done(t("wakeAdded", { text: wake.trim() }));
      setWake("");
      onDone();
    },
    onError: notify.failed,
  });
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (wake.trim() !== "") {
          add.mutate();
        }
      }}
    >
      <Input label={t("wakeWord")} placeholder={t("wakeExample")} value={wake} onChange={(event) => setWake(event.target.value)} />
      <Button type="submit" variant="secondary" size="sm" icon={PlusIcon} className="self-start" loading={add.isPending} disabled={wake.trim() === ""}>
        {t("addWake")}
      </Button>
    </form>
  );
}

/** No phrase to record yet: take a command set's commands as phrases and add the wake words, here, without leaving. */
function NoPhrases({ onDone }: { onDone: () => void }) {
  const t = useTranslations("give");
  const notify = useNotify();
  const cache = useQueryClient();
  const sets = useCommandSets();
  const [chosen, setChosen] = useState("");
  const setId = chosen || sets.data?.rows[0]?.id || "";
  const done = () => {
    void cache.invalidateQueries({ queryKey: ["phrases"] });
    onDone();
  };
  const take = useMutation({
    mutationFn: () => api<{ added: number; kept: number }>("/phrases/import", { method: "POST", json: { commandSetId: setId } }),
    onSuccess: (result) => {
      notify.done(t("tookCommands", { count: result.added + result.kept }));
      done();
    },
    onError: notify.failed,
  });
  return (
    <div className="flex flex-col gap-4">
      <span className="flex flex-col gap-1">
        <span className="font-medium">{t("noPhrases")}</span>
        <span className="text-sm text-pretty text-kumo-subtle">{t("noPhrasesLead")}</span>
      </span>
      {sets.data && sets.data.rows.length > 0 ? (
        <div className="flex flex-col gap-2">
          <Select
            label={t("takeFrom")}
            value={setId}
            onValueChange={(next) => setChosen(String(next ?? ""))}
            items={Object.fromEntries(sets.data.rows.map((one) => [one.id, one.name]))}
            className="w-full"
          />
          <Button variant="secondary" size="sm" icon={DownloadSimpleIcon} className="self-start" loading={take.isPending} disabled={!setId} onClick={() => take.mutate()}>
            {t("takeCommands")}
          </Button>
        </div>
      ) : null}
      <WakeForm onDone={done} />
      <Link href="/phrases" className="text-sm text-kumo-link hover:underline">
        {t("toPhrases")}
      </Link>
    </div>
  );
}

/** The last word before giving: how many boards take the work, which have open work it replaces, which are left out. */
function ConfirmGive({ deviceIds, work, onClose }: { deviceIds: string[]; work: Work; onClose: () => void }) {
  const t = useTranslations("give");
  const common = useTranslations("common");
  const faultOf = useFault();
  const notify = useNotify();
  const router = useRouter();
  const cache = useQueryClient();
  const body = { deviceIds, ...bodyOf(work), styles: work.styles, takes: work.takes };
  const preview = useQuery({
    queryKey: ["recording", "work-give", JSON.stringify(body)],
    retry: false,
    queryFn: () => api<Given>("/recording/work", { method: "POST", json: { ...body, dryRun: true } }),
  });
  const give = useMutation({
    mutationFn: () => api<Given>("/recording/work", { method: "POST", json: body }),
    onSuccess: (done) => {
      void cache.invalidateQueries({ queryKey: SAMPLE_KEYS.all });
      notify.done(t("given", { count: done.given }), t("givenHint"));
      router.push("/record");
    },
    onError: shownInline,
  });
  const seen = preview.data;
  const left = seen?.boards.filter((one) => one.reason !== null) ?? [];
  const replaced = seen?.boards.filter((one) => one.replaces) ?? [];
  const nameOf = (one: GivenBoard) => one.name ?? one.deviceId;
  return (
    <LayerDialog.Root open onOpenChange={(open) => (open ? null : onClose())} dismissDisabled={give.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("confirmTitle", { count: deviceIds.length })}</LayerDialog.Title>
        <LayerDialog.Description>{t("confirmLead")}</LayerDialog.Description>
        <LayerDialog.Body>
          {preview.isError ? (
            <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(preview.error)} />
          ) : !seen ? (
            <SkeletonLine minWidth={40} maxWidth={80} />
          ) : (
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-1 rounded-lg bg-kumo-tint px-3 py-2.5">
                <span className="font-medium">{t("confirmGiven", { count: seen.given })}</span>
                <span className="text-sm tabular-nums">
                  {t("confirmEach", {
                    phrases: seen.phrases,
                    styles: seen.styles.length,
                    takes: seen.takes,
                    near: seen.wake > 0 ? seen.near : 0,
                    total: seen.perPerson,
                    minutes: Math.max(1, Math.round(seen.perPersonSeconds / kSecondsPerMinute)),
                  })}
                </span>
                {seen.boards.some((one) => one.people > 0) ? (
                  <span className="text-sm text-pretty text-kumo-subtle">
                    {t("confirmReady", { count: seen.boards.reduce((sum, one) => sum + one.people, 0) })}
                  </span>
                ) : null}
              </div>
              {replaced.length > 0 ? (
                <Banner
                  variant="alert"
                  icon={<WarningCircleIcon weight="fill" />}
                  title={t("confirmReplaces", { count: replaced.length })}
                  description={`${replaced.slice(0, 5).map(nameOf).join(", ")}${replaced.length > 5 ? ", …" : ""}. ${t("confirmReplacesHint")}`}
                />
              ) : null}
              {left.length > 0 ? (
                <div className="flex flex-col gap-1">
                  <span className="text-sm font-medium">{t("confirmLeft", { count: left.length })}</span>
                  <ul className="m-0 flex max-h-40 list-none flex-col overflow-y-auto rounded-lg border border-kumo-hairline p-0">
                    {left.map((one) => (
                      <li key={one.deviceId} className="flex flex-col border-b border-kumo-hairline px-3 py-2 last:border-0">
                        <span className="truncate">{nameOf(one)}</span>
                        <span className="text-sm text-kumo-subtle">{t(`skip_${one.reason ?? "DEVICE_NOT_FOUND"}`)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              <p className="m-0 text-sm text-pretty text-kumo-subtle">{t("confirmAfter")}</p>
            </div>
          )}
          {give.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(give.error)} /> : null}
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary loading={give.isPending} disabled={!seen || seen.given === 0} onClick={() => give.mutate()}>
            {t("give", { count: seen?.given ?? 0 })}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}

export default function GivePage() {
  return (
    <Suspense>
      <GiveWork />
    </Suspense>
  );
}
