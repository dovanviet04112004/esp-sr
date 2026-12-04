"use client";

import { Banner, Button, Combobox, LayerDialog, Textarea } from "@cloudflare/kumo";
import { PlayIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import { Suspense, useEffect, useMemo, useState } from "react";

import { JOB_STATUSES, JobStatePill, stillGoing, useRanFor, type Chain, type ChainDetail } from "@/components/jobs/progress";
import { useLiveWorkers, WorkersCard } from "@/components/jobs/workers";
import { DataTable, type Column } from "@/components/tables/data-table";
import { FilterBar, useSettled } from "@/components/ui/filter-bar";
import { shownInline, useNotify } from "@/components/ui/notify";
import { PageHeader, PageLayout } from "@/components/ui/page";
import { StatePill } from "@/components/ui/pill";
import { useRouter } from "@/i18n/navigation";
import { api, ApiError } from "@/lib/api";
import { useFault } from "@/lib/fault";
import { fold } from "@/lib/format";
import type { Page } from "@/lib/socket";
import { useUrlState } from "@/lib/url-state";

interface Offer {
  chain: string;
  group: string;
  description: string;
  params: string[];
  gpu: boolean;
  steps: { goal: string; gpu: boolean; run: "makes" | "takes" | null; needs: string[] }[];
  workers: string[];
}

interface Counts {
  all: number;
  byStatus: Record<string, number>;
}

const kPage = 50;
const kRereadMs = 5_000;
const DEFAULTS = { q: "", status: "" };
const KEYS = { list: ["chains", "list"] as const, counts: ["chains", "counts"] as const, catalogue: ["chains", "catalogue"] as const };

function Chains() {
  const t = useTranslations("chains");
  const jobs = useTranslations("jobs");
  const format = useFormatter();
  const ranFor = useRanFor();
  const router = useRouter();
  const [url, setUrl] = useUrlState(DEFAULTS);
  const [typed, setTyped] = useState(url.q);
  const settled = useSettled(typed.trim());
  const [adding, setAdding] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (settled !== url.q) {
      setUrl({ q: settled });
    }
  }, [settled, url.q, setUrl]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const key = new URLSearchParams(Object.entries({ search: url.q, status: url.status }).filter(([, value]) => value !== "")).toString();
  const chains = useInfiniteQuery({
    queryKey: [...KEYS.list, key],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => {
      const query = new URLSearchParams(key);
      query.set("skip", String(pageParam));
      query.set("take", String(kPage));
      return api<Page<Chain>>(`/chains?${query.toString()}`);
    },
    getNextPageParam: (last, pages) => {
      const shown = pages.reduce((sum, one) => sum + one.rows.length, 0);
      return shown < last.total ? shown : undefined;
    },
    refetchInterval: (query) => (query.state.data?.pages.some((page) => page.rows.some(stillGoing)) ? kRereadMs : false),
  });
  const counts = useQuery({ queryKey: KEYS.counts, queryFn: () => api<Counts>("/chains/counts"), refetchInterval: kRereadMs });
  const live = useLiveWorkers();
  const rows = chains.data?.pages.flatMap((page) => page.rows);
  const first = chains.data?.pages[0];

  const columns: Column<Chain>[] = [
    {
      id: "chain",
      header: t("chain"),
      priority: 1,
      truncate: true,
      card: (row) => row.chain,
      cell: (row) => (
        <span className="flex min-w-0 flex-col">
          <span className="truncate font-mono text-sm">{row.chain}</span>
          {row.params.length > 0 ? <span className="truncate font-mono text-xs text-kumo-subtle">{row.params.join(" ")}</span> : null}
        </span>
      ),
    },
    { id: "status", header: jobs("status"), priority: 1, cell: (row) => <JobStatePill status={row.status} /> },
    {
      id: "step",
      header: t("stepColumn"),
      priority: 2,
      truncate: true,
      cell: (row) =>
        row.current ? (
          <span className="truncate">{t("progress", { step: row.current.step + 1, steps: row.steps, goal: row.current.goal })}</span>
        ) : (
          <span className="text-kumo-subtle">{t("progressDone", { steps: row.steps })}</span>
        ),
    },
    { id: "host", header: jobs("host"), priority: 3, cell: (row) => row.host ?? <span className="text-kumo-subtle">{t("hostNone")}</span> },
    {
      id: "created",
      header: jobs("created"),
      priority: 2,
      cell: (row) => <span className="whitespace-nowrap tabular-nums">{format.dateTime(new Date(row.createdAt), { dateStyle: "short", timeStyle: "short" })}</span>,
    },
    { id: "ran", header: jobs("ran"), priority: 2, numeric: true, cell: (row) => ranFor(row, now) ?? "" },
  ];

  return (
    <>
      <PageHeader
        title={t("title")}
        description={t("lead")}
        actions={
          <Button variant="primary" icon={PlayIcon} onClick={() => setAdding(true)}>
            {t("run")}
          </Button>
        }
      />
      <PageLayout aside={<WorkersCard live={live} />}>
        <FilterBar
          search={{ value: typed, onChange: setTyped, placeholder: t("searchHint") }}
          filters={[
            {
              key: "status",
              label: jobs("status"),
              value: url.status,
              onChange: (next) => setUrl({ status: next }),
              items: { "": jobs("statusAll"), ...Object.fromEntries(JOB_STATUSES.map((one) => [one, jobs(`status_${one}`)])) },
              counts: counts.data ? { "": counts.data.all, ...counts.data.byStatus } : undefined,
            },
          ]}
        />
        <DataTable
          id="chains"
          columns={columns}
          rows={rows}
          keyOf={(row) => row.id}
          pending={chains.isPending}
          failed={chains.isError}
          onRetry={() => void chains.refetch()}
          onRowClick={(row) => router.push(`/chains/${row.id}`)}
          empty={key ? t("noMatch") : t("empty")}
          emptyHint={key ? undefined : t("emptyHint")}
          cardLead="chain"
          cardTrailing="status"
          paging={
            first
              ? {
                  shown: rows?.length ?? 0,
                  total: first.total,
                  exact: first.totalIsExact,
                  onMore: chains.hasNextPage ? () => void chains.fetchNextPage() : undefined,
                  loading: chains.isFetchingNextPage,
                }
              : undefined
          }
        />
      </PageLayout>
      {adding ? <RunChain open onOpenChange={setAdding} gpuLive={(live ?? []).some((one) => one.gpu)} /> : null}
    </>
  );
}

/** The steps of a chain in order, each with what it needs: a GPU, the chain's run, a value a person picks. */
function StepsPreview({ offer }: { offer: Offer }) {
  const t = useTranslations("chains");
  return (
    <ol className="m-0 flex list-none flex-col gap-1 p-0">
      {offer.steps.map((step, at) => (
        <li key={step.goal} className="flex flex-wrap items-center gap-2 text-sm">
          <span className="w-5 text-end text-kumo-subtle tabular-nums">{at + 1}</span>
          <span className="font-mono">{step.goal}</span>
          {step.gpu ? <StatePill tone="idle">{t("stepGpu")}</StatePill> : null}
          {step.run ? <span className="text-kumo-subtle">{t(step.run === "makes" ? "makesRun" : "takesRun")}</span> : null}
          {step.needs.length > 0 ? <StatePill tone="waiting">{t("needs", { names: step.needs.join(", ") })}</StatePill> : null}
        </li>
      ))}
    </ol>
  );
}

/** Start a chain of a live worker's catalogue with NAME=value parameters for every step, one per line. */
function RunChain({ open, onOpenChange, gpuLive }: { open: boolean; onOpenChange: (open: boolean) => void; gpuLive: boolean }) {
  const t = useTranslations("chains");
  const jobs = useTranslations("jobs");
  const common = useTranslations("common");
  const router = useRouter();
  const notify = useNotify();
  const faultOf = useFault();
  const offers = useQuery({ queryKey: KEYS.catalogue, queryFn: () => api<Offer[]>("/chains/catalogue") });
  const [picked, setPicked] = useState<Offer | null>(null);
  const [params, setParams] = useState("");
  const lines = useMemo(() => params.split("\n").map((one) => one.trim()).filter(Boolean), [params]);
  const run = useMutation({
    mutationFn: () => api<ChainDetail>("/chains", { method: "POST", json: { chain: picked?.chain, params: lines } }),
    onSuccess: (chain) => {
      notify.done(t("queued", { chain: chain.chain }));
      onOpenChange(false);
      router.push(`/chains/${chain.id}`);
    },
    onError: shownInline,
  });
  const loose = run.error instanceof ApiError && run.error.code === "VALIDATION_FAILED";
  const add = (name: string) => setParams((held) => `${held.trim() ? `${held.trimEnd()}\n` : ""}${name}=`);
  const none = (offers.data ?? []).length === 0;
  return (
    <LayerDialog.Root open={open} onOpenChange={onOpenChange} dismissDisabled={run.isPending}>
      <LayerDialog.Content size="lg" closeLabel={common("close")}>
        <LayerDialog.Title>{t("runTitle")}</LayerDialog.Title>
        <LayerDialog.Description>{t("runLead")}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            <Combobox
              items={offers.data ?? []}
              value={picked}
              onValueChange={(next) => setPicked((next as Offer | null) ?? null)}
              itemToStringLabel={(one: Offer) => one.chain}
              isItemEqualToValue={(one: Offer, other: Offer) => one.chain === other.chain}
              filter={(one: Offer, typed: string) => fold(`${one.chain} ${one.group} ${one.description}`).includes(fold(typed.trim()))}
              label={t("chain")}
              disabled={offers.isPending || none}
            >
              <Combobox.TriggerValue className="w-full font-mono" placeholder={none ? t("chainsNone") : t("chainPick")} />
              <Combobox.Content>
                <Combobox.Input placeholder={common("search")} aria-label={t("chain")} />
                <Combobox.Empty>{common("noMatch")}</Combobox.Empty>
                <Combobox.List>
                  {(one: Offer) => (
                    <Combobox.Item key={one.chain} value={one}>
                      <span className="flex min-w-0 flex-col">
                        <span className="font-mono text-sm">{one.chain}</span>
                        <span className="truncate text-sm text-kumo-subtle">{one.description}</span>
                      </span>
                    </Combobox.Item>
                  )}
                </Combobox.List>
              </Combobox.Content>
            </Combobox>
            {picked ? (
              <div className="flex flex-col gap-2">
                <span className="text-sm text-kumo-subtle">{picked.description}</span>
                <StepsPreview offer={picked} />
                <span className="text-sm text-kumo-subtle">
                  {picked.gpu ? (gpuLive ? jobs("needsGpu") : jobs("needsGpuNone")) : jobs("cpuIsEnough")} ·{" "}
                  {picked.workers.length > 0 ? jobs("onWorkers", { names: picked.workers.join(", ") }) : t("noWorkerFits")}
                </span>
              </div>
            ) : null}
            <Textarea
              label={jobs("params")}
              description={t("paramsHint")}
              error={loose ? t("paramsInvalid") : undefined}
              className="w-full font-mono"
              rows={3}
              value={params}
              onChange={(event) => setParams(event.target.value)}
            />
            {picked && picked.params.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm text-kumo-subtle">{jobs("paramsUsual")}</span>
                {picked.params.map((name) => (
                  <Button key={name} size="xs" variant="secondary" className="font-mono" onClick={() => add(name)}>
                    {name}
                  </Button>
                ))}
              </div>
            ) : null}
            {run.isError && !loose ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(run.error)} /> : null}
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary loading={run.isPending} disabled={!picked} onClick={() => run.mutate()}>
            {t("runSubmit")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}

/** Chains of make goals from data to .espdl, each run step by step on one worker (KEHOACH 10.9, 10.12). */
export default function ChainsPage() {
  return (
    <Suspense>
      <Chains />
    </Suspense>
  );
}
