"use client";

import { Banner, Button, LayerCard, LayerDialog } from "@cloudflare/kumo";
import { CheckSquareIcon, MicrophoneIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { Suspense, useEffect, useMemo, useState, type ReactNode } from "react";

import { CHIP_NAME, useDeviceColumns } from "@/components/devices/shared";
import { useCrumb } from "@/components/nav/breadcrumb";
import { chosenPhrases, handedPhrases, PhrasePicker, picksOf, usualPicks, type Picks } from "@/components/samples/phrase-picker";
import { PHRASE_KEYS, StylePicker, TakesPicker, type PhraseChoices, type SampleStyle, type WorkRow } from "@/components/samples/shared";
import { DataTable, type Column } from "@/components/tables/data-table";
import { BottomBar } from "@/components/ui/bottom-bar";
import { Failed } from "@/components/ui/failed";
import { FilterBar, useSettled } from "@/components/ui/filter-bar";
import { shownInline, useNotify } from "@/components/ui/notify";
import { PageHeader } from "@/components/ui/page";
import { StatePill } from "@/components/ui/pill";
import { SkeletonLine } from "@/components/ui/skeleton";
import { useRouter } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { useFault } from "@/lib/fault";
import { DEVICE_KEYS, SAMPLE_KEYS, useDeviceCounts, type DeviceRow, type Page } from "@/lib/socket";
import { useUrlState } from "@/lib/url-state";

const kPage = 50;
// The api's BATCH_MAX boards a work goes to at once, and its largest page.
const kBatchMax = 500;
const kPageMax = 200;
// Fewer boards than this are found by eye: no search, no filters.
const kFewBoards = 8;
const kSecondsPerMinute = 60;
const DEFAULTS = { q: "", show: "", project: "", chip: "", device: "" };

interface Given {
  phrases: number;
  near: number;
  styles: SampleStyle[];
  takes: number;
  perPerson: number;
  perPersonSeconds: number;
  boards: { deviceId: string; name: string | null; reason: string | null; replaces: boolean; people: number }[];
  given: number;
  replaced: number;
  skipped: number;
}

function filterOf(url: typeof DEFAULTS): URLSearchParams {
  const asked = { search: url.q, show: url.show, project: url.project, chip: url.chip };
  return new URLSearchParams([["recording", "true"], ...Object.entries(asked).filter(([, value]) => value !== "")]);
}

async function pageOf(filter: string, skip: number, take: number): Promise<Page<DeviceRow>> {
  const query = new URLSearchParams(filter);
  query.set("skip", String(skip));
  query.set("take", String(take));
  return api<Page<DeviceRow>>(`/devices?${query.toString()}`);
}

// Every board the filter matches that has an owner, up to what one work may go to.
async function everyMatching(filter: string): Promise<DeviceRow[]> {
  const found: DeviceRow[] = [];
  for (let skip = 0; found.length < kBatchMax; skip += kPageMax) {
    const page = await pageOf(filter, skip, kPageMax);
    found.push(...page.rows.filter(records));
    if (page.rows.length < kPageMax || skip + kPageMax >= page.total) {
      break;
    }
  }
  return found.slice(0, kBatchMax);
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

// Only a board linked to an account has people to record (KEHOACH 10.7).
const records = (row: DeviceRow): boolean => row.owner !== null;

/** Giao thu (KEHOACH 10.7): on which boards, which phrases, read how, with what that asks of each person always in sight. */
function GiveWork() {
  const t = useTranslations("give");
  const faultOf = useFault();
  const notify = useNotify();
  const router = useRouter();
  const cache = useQueryClient();
  const [url] = useUrlState(DEFAULTS);
  const [boards, setBoards] = useState<ReadonlyMap<string, DeviceRow>>(new Map());
  const [brought] = useState(handedPhrases);
  const [ownPicks, setOwnPicks] = useState<Picks | null>(() => brought && picksOf(brought));
  const [styles, setStyles] = useState<SampleStyle[] | null>(null);
  const [takes, setTakes] = useState<number | null>(null);
  const [replacing, setReplacing] = useState(false);
  useCrumb(t("title"));

  const choices = useQuery({ queryKey: PHRASE_KEYS.choices, queryFn: () => api<PhraseChoices>("/phrases/choices") });
  const inUse = useMemo(() => new Set([...boards.values()].flatMap((one) => one.commandSet?.id ?? [])), [boards]);
  const picks = useMemo(() => ownPicks ?? (choices.data && usualPicks(choices.data, inUse)), [ownPicks, choices.data, inUse]);
  const picked = useMemo(() => (choices.data && picks ? chosenPhrases(choices.data, picks) : new Set<string>()), [choices.data, picks]);
  const body = {
    deviceIds: [...boards.keys()].sort(),
    phraseIds: [...picked].sort(),
    ...(styles ? { styles } : {}),
    ...(takes ? { takes } : {}),
  };
  const asks = JSON.stringify(body);
  const preview = useQuery({
    queryKey: ["recording", "work-preview", asks],
    // No style picked is nobody's work, and the api would read it as the usual ones.
    enabled: styles?.length !== 0,
    retry: false,
    placeholderData: keepPreviousData,
    queryFn: () => api<Given>("/recording/work", { method: "POST", json: { ...body, dryRun: true } }),
  });
  const seen = preview.data;
  const give = useMutation({
    mutationFn: () => api<Given>("/recording/work", { method: "POST", json: body }),
    onSuccess: (done) => {
      void cache.invalidateQueries({ queryKey: SAMPLE_KEYS.all });
      notify.done(t("given", { count: done.given }), t("givenHint"));
      router.push("/record");
    },
    onError: shownInline,
  });
  const lacking = boards.size === 0 ? t("needBoard") : picked.size === 0 ? t("needPhrase") : styles?.length === 0 ? t("needStyle") : null;
  const bare = (seen?.boards ?? []).filter((one) => one.reason === null && one.people === 0);
  const busy = (seen?.boards ?? []).filter((one) => one.replaces);

  return (
    <>
      <PageHeader title={t("title")} description={t("lead")} />
      <div className="flex flex-col gap-8">
        <Step at={1} title={t("boardsTitle")}>
          <Boards chosen={boards} first={url.device} onChange={setBoards} />
        </Step>
        {bare.length > 0 ? (
          <Banner
            variant="alert"
            icon={<WarningCircleIcon weight="fill" />}
            title={t("nobody", { count: bare.length, board: bare[0]?.name ?? bare[0]?.deviceId ?? "" })}
            description={t("nobodyHint")}
          />
        ) : null}
        <Step at={2} title={t("phrasesTitle")}>
          <LayerCard className="p-4">
            {choices.isError ? (
              <Failed onRetry={() => void choices.refetch()} error={choices.error} />
            ) : choices.data && picks ? (
              <PhrasePicker choices={choices.data} inUse={inUse} brought={brought ?? []} picks={picks} onChange={setOwnPicks} />
            ) : (
              <SkeletonLine minWidth={40} maxWidth={80} />
            )}
          </LayerCard>
        </Step>
        <Step at={3} title={t("howTitle")}>
          <LayerCard className="flex flex-col gap-5 p-4">
            <StylePicker picked={styles ?? seen?.styles ?? []} onChange={setStyles} />
            <TakesPicker takes={takes ?? seen?.takes ?? 1} onChange={setTakes} />
          </LayerCard>
        </Step>
        {preview.isError || give.isError ? (
          <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(give.error ?? preview.error)} />
        ) : null}
      </div>
      <BottomBar pinned className="flex-nowrap justify-between">
        {lacking || !seen ? (
          <span className="min-w-0 flex-1 text-kumo-subtle">{lacking ?? "…"}</span>
        ) : (
          <span className="flex min-w-0 flex-1 flex-col tabular-nums md:flex-row md:items-baseline md:gap-3">
            <span className="font-medium">{t("each", { total: seen.perPerson, minutes: Math.max(1, Math.round(seen.perPersonSeconds / kSecondsPerMinute)) })}</span>
            <span className="truncate text-sm text-kumo-subtle">
              {t("sum", { boards: boards.size, phrases: seen.phrases, styles: seen.styles.length, takes: seen.takes, near: seen.near })}
            </span>
          </span>
        )}
        <Button
          variant="primary"
          icon={MicrophoneIcon}
          disabled={lacking !== null || !seen || seen.given === 0 || preview.isPlaceholderData}
          loading={give.isPending}
          onClick={() => (busy.length > 0 ? setReplacing(true) : give.mutate())}
        >
          {t("give")}
        </Button>
      </BottomBar>
      {replacing ? (
        <Replace
          names={busy.map((one) => one.name ?? one.deviceId)}
          pending={give.isPending}
          onClose={() => setReplacing(false)}
          onGive={() => {
            setReplacing(false);
            give.mutate();
          }}
        />
      ) : null}
    </>
  );
}

/** One choice of the page, numbered in the order they are made. */
function Step({ at, title, children }: { at: number; title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="m-0 flex items-center gap-2 text-lg font-semibold">
        <span className="grid size-6 shrink-0 place-items-center rounded-full bg-kumo-tint text-sm tabular-nums">{at}</span>
        {title}
      </h2>
      {children}
    </section>
  );
}

/** The boards that record, each with the set it listens by and the work it already has; a few are only ticked, many are
 *  searched and filtered too. The one board that can record comes ticked. */
function Boards({ chosen, first, onChange }: { chosen: ReadonlyMap<string, DeviceRow>; first: string; onChange: (next: ReadonlyMap<string, DeviceRow>) => void }) {
  const t = useTranslations("give");
  const devicesT = useTranslations("devices");
  const [url, setUrl] = useUrlState(DEFAULTS);
  const [typed, setTyped] = useState(url.q);
  const settled = useSettled(typed.trim());
  const [everyOne, setEveryOne] = useState(false);
  const [picking, setPicking] = useState(false);
  const [started, setStarted] = useState(false);
  const counts = useDeviceCounts();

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
  const page = devices.data?.pages[0];
  const total = page?.total ?? 0;
  const ids = (rows ?? []).map((one) => one.deviceId);
  const works = useQuery({ queryKey: SAMPLE_KEYS.works(`open=true&deviceIds=${ids.join(",")}`), enabled: ids.length > 0, queryFn: () => openWorkOf(ids) });

  // The board somebody came from, else the only one that can record.
  const asked = useQuery({ queryKey: DEVICE_KEYS.one(first), enabled: first !== "", queryFn: () => api<DeviceRow>(`/devices/${encodeURIComponent(first)}`) });
  useEffect(() => {
    if (started || !rows || (first !== "" && asked.isPending)) {
      return;
    }
    setStarted(true);
    const able = rows.filter(records);
    const one = asked.data ?? (able.length === 1 ? able[0] : undefined);
    if (one && records(one)) {
      onChange(new Map([[one.deviceId, one]]));
    }
  }, [started, rows, first, asked.isPending, asked.data, onChange]);

  const state = useDeviceColumns(true).filter((one) => one.id === "device" || one.id === "state");
  const columns: Column<DeviceRow>[] = [
    ...state,
    {
      id: "set",
      header: t("colSet"),
      priority: 2,
      cell: (row) => row.commandSet?.name ?? <span className="text-kumo-subtle">{t("setNone")}</span>,
    },
    {
      id: "work",
      header: t("colWork"),
      priority: 1,
      card: (row) => {
        const open = works.data?.get(row.deviceId);
        return !records(row) ? t("noOwner") : open ? t("hasWork", { done: open.done, total: open.total }) : t("noWork");
      },
      cell: (row) => {
        const open = works.data?.get(row.deviceId);
        if (!records(row)) {
          return <span className="text-kumo-warning">{t("noOwner")}</span>;
        }
        return open ? <StatePill tone="waiting">{t("hasWork", { done: open.done, total: open.total })}</StatePill> : <span className="text-kumo-subtle">{t("noWork")}</span>;
      },
    },
  ];
  const filtered = url.q !== "" || url.show !== "" || url.project !== "" || url.chip !== "";
  const able = (rows ?? []).filter(records);
  const allLoaded = able.length > 0 && able.every((one) => chosen.has(one.deviceId));
  const keep = (next: ReadonlySet<string>) => {
    setEveryOne(false);
    const held = [...chosen.values(), ...(rows ?? [])].filter((one) => next.has(one.deviceId));
    onChange(new Map(held.map((one) => [one.deviceId, one])));
  };
  const every = async () => {
    setPicking(true);
    try {
      onChange(new Map((await everyMatching(key)).map((one) => [one.deviceId, one])));
      setEveryOne(true);
    } finally {
      setPicking(false);
    }
  };

  return (
    <div className="flex flex-col">
      {total > kFewBoards || filtered ? (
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
      ) : null}
      {allLoaded && total > (rows?.length ?? 0) && !everyOne ? (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg bg-kumo-tint px-3 py-2 text-sm">
          <span>{t("chosenLoaded", { count: chosen.size })}</span>
          <Button variant="ghost" size="sm" icon={CheckSquareIcon} loading={picking} onClick={() => void every()}>
            {t("chooseEvery", { count: Math.min(total, kBatchMax) })}
          </Button>
        </div>
      ) : null}
      <DataTable
        id="give-boards"
        columns={columns}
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
        choiceBar={total > kFewBoards || filtered}
        choosable={records}
        chosen={new Set(chosen.keys())}
        onChosenChange={keep}
        chosenLabel={t(everyOne ? "chosenEvery" : "chosen", { count: chosen.size })}
        paging={
          page && total > kFewBoards
            ? {
                shown: rows?.length ?? 0,
                total: page.total,
                exact: page.totalIsExact,
                onMore: devices.hasNextPage ? () => void devices.fetchNextPage() : undefined,
                loading: devices.isFetchingNextPage,
              }
            : undefined
        }
      />
    </div>
  );
}

/** Asked only when it costs something: a board's open work closes for the new one. */
function Replace({ names, pending, onClose, onGive }: { names: string[]; pending: boolean; onClose: () => void; onGive: () => void }) {
  const t = useTranslations("give");
  const common = useTranslations("common");
  return (
    <LayerDialog.Alert open onOpenChange={(open) => (open ? null : onClose())} dismissDisabled={pending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("replaceTitle", { count: names.length })}</LayerDialog.Title>
        <LayerDialog.Description>{t("replaceWarn")}</LayerDialog.Description>
        <LayerDialog.Body>
          <p className="m-0 text-sm text-kumo-subtle">{names.slice(0, kFewBoards).join(", ") + (names.length > kFewBoards ? ", …" : "")}</p>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary loading={pending} onClick={onGive}>
            {t("replaceGive")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Alert>
  );
}

export default function GivePage() {
  return (
    <Suspense>
      <GiveWork />
    </Suspense>
  );
}
