"use client";

import { Banner, Button, Combobox, LayerDialog, Textarea } from "@cloudflare/kumo";
import { PlayIcon, StopIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import { Suspense, useEffect, useMemo, useState } from "react";

import { JobRecord } from "@/components/jobs/job-record";
import { JOB_STATUSES, JobStatePill, stillGoing, useRanFor, type Job } from "@/components/jobs/progress";
import { useLiveWorkers, WorkersCard } from "@/components/jobs/workers";
import { BatchButton } from "@/components/tables/batch";
import { DataTable, type Column } from "@/components/tables/data-table";
import { FilterBar, useSettled } from "@/components/ui/filter-bar";
import { shownInline, useNotify } from "@/components/ui/notify";
import { PageHeader, PageLayout, RecordDialog, useDeskOnly } from "@/components/ui/page";
import { api, ApiError } from "@/lib/api";
import { useFault } from "@/lib/fault";
import { fold } from "@/lib/format";
import type { Page } from "@/lib/socket";
import { useUrlState } from "@/lib/url-state";

interface Goal {
  goal: string;
  group: string;
  description: string;
  gpu: boolean;
  params: string[];
  /** A goal that copies a dataset runs only from that dataset's page, one that screens an import only from its own
   *  page (KEHOACH 10.9). */
  dataset: boolean;
  import: boolean;
  workers: string[];
}

interface Counts {
  all: number;
  byStatus: Record<string, number>;
}

const kPage = 50;
const kRereadMs = 5_000;
const DEFAULTS = { q: "", status: "", job: "" };
const KEYS = { list: ["jobs", "list"] as const, counts: ["jobs", "counts"] as const, goals: ["jobs", "goals"] as const };

function Jobs() {
  const t = useTranslations("jobs");
  const format = useFormatter();
  const ranFor = useRanFor();
  const [url, setUrl] = useUrlState(DEFAULTS);
  const [typed, setTyped] = useState(url.q);
  const settled = useSettled(typed.trim());
  const [adding, setAdding] = useState(false);
  const deskOnly = useDeskOnly(t("runTitle"), t("deskOnly"));
  const [now, setNow] = useState(() => Date.now());
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    if (settled !== url.q) {
      setUrl({ q: settled });
    }
  }, [settled, url.q, setUrl]);

  const filter = new URLSearchParams(Object.entries({ search: url.q, status: url.status }).filter(([, value]) => value !== ""));
  const key = filter.toString();
  const jobs = useInfiniteQuery({
    queryKey: [...KEYS.list, key],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => {
      const query = new URLSearchParams(key);
      query.set("skip", String(pageParam));
      query.set("take", String(kPage));
      return api<Page<Job>>(`/jobs?${query.toString()}`);
    },
    getNextPageParam: (last, pages) => {
      const shown = pages.reduce((sum, one) => sum + one.rows.length, 0);
      return shown < last.total ? shown : undefined;
    },
    refetchInterval: (query) =>
      query.state.data?.pages.some((page) => page.rows.some(stillGoing))
        ? kRereadMs
        : false,
  });
  const counts = useQuery({ queryKey: KEYS.counts, queryFn: () => api<Counts>("/jobs/counts"), refetchInterval: kRereadMs });
  const live = useLiveWorkers();
  const rows = jobs.data?.pages.flatMap((page) => page.rows);
  const first = jobs.data?.pages[0];

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const columns: Column<Job>[] = [
    {
      id: "goal",
      header: t("goal"),
      priority: 1,
      truncate: true,
      card: (row) => row.goal,
      cell: (row) => (
        <span className="flex min-w-0 flex-col">
          <span className="truncate font-mono text-sm">{row.goal}</span>
          {row.chain ? (
            <span className="truncate text-xs text-kumo-subtle">{t("ofChain", { chain: row.chain.chain, step: row.chain.step + 1, steps: row.chain.steps })}</span>
          ) : row.params.length > 0 ? (
            <span className="truncate font-mono text-xs text-kumo-subtle">{row.params.join(" ")}</span>
          ) : null}
        </span>
      ),
    },
    { id: "status", header: t("status"), priority: 1, cell: (row) => <JobStatePill status={row.status} /> },
    { id: "host", header: t("host"), priority: 3, cell: (row) => row.host ?? <span className="text-kumo-subtle">{t("hostNone")}</span> },
    {
      id: "created",
      header: t("created"),
      priority: 1,
      cell: (row) => <span className="whitespace-nowrap tabular-nums">{format.dateTime(new Date(row.createdAt), { dateStyle: "short", timeStyle: "short" })}</span>,
    },
    { id: "ran", header: t("ran"), priority: 2, numeric: true, cell: (row) => ranFor(row, now) ?? "" },
  ];

  return (
    <>
      <PageHeader
        title={t("title")}
        description={t("lead")}
        actions={
          <Button variant="primary" icon={PlayIcon} onClick={() => deskOnly.run(() => setAdding(true))}>
            {t("run")}
          </Button>
        }
      />
      <PageLayout
        aside={<WorkersCard live={live} />}
      >
        <FilterBar
          search={{ value: typed, onChange: setTyped, placeholder: t("searchHint") }}
          filters={[
            {
              key: "status",
              label: t("status"),
              value: url.status,
              onChange: (next) => setUrl({ status: next }),
              items: { "": t("statusAll"), ...Object.fromEntries(JOB_STATUSES.map((one) => [one, t(`status_${one}`)])) },
              counts: counts.data ? { "": counts.data.all, ...counts.data.byStatus } : undefined,
            },
          ]}
        />
        <DataTable
          id="jobs"
          columns={columns}
          rows={rows}
          keyOf={(row) => row.id}
          pending={jobs.isPending}
          failed={jobs.isError}
          onRetry={() => void jobs.refetch()}
          onRowClick={(row) => setUrl({ job: row.id })}
          selectable
          chosen={chosen}
          onChosenChange={setChosen}
          bulk={(picked) => {
            const going = picked.filter((row) => (row.status === "WAITING" || row.status === "QUEUED" || row.status === "RUNNING")).map((row) => row.id);
            return going.length > 0 ? (
              <BatchButton
                path="/jobs/cancel-many"
                ids={going}
                variant="secondary-destructive"
                icon={StopIcon}
                label={t("cancelMany", { count: going.length })}
                confirm={{ title: t("cancelManyTitle", { count: going.length }), warn: t("cancelManyWarn"), action: t("cancelMany", { count: going.length }) }}
                invalidate={[["jobs"]]}
                said={(count) => t("cancelledMany", { count })}
                onDone={() => setChosen(new Set())}
              />
            ) : (
              <span className="text-sm text-kumo-subtle">{t("cancelNone")}</span>
            );
          }}
          empty={key ? t("noMatch") : t("empty")}
          emptyHint={key ? undefined : t("emptyHint")}
          cardLead="goal"
          cardTrailing="status"
          paging={
            first
              ? {
                  shown: rows?.length ?? 0,
                  total: first.total,
                  exact: first.totalIsExact,
                  onMore: jobs.hasNextPage ? () => void jobs.fetchNextPage() : undefined,
                  loading: jobs.isFetchingNextPage,
                }
              : undefined
          }
        />
      </PageLayout>
      {deskOnly.sheet}
      {adding ? <RunGoal open onOpenChange={setAdding} gpuLive={(live ?? []).some((one) => one.gpu)} onQueued={(job) => setUrl({ job })} /> : null}
      {url.job ? (
        <JobRecord id={url.job} onOpen={(job) => setUrl({ job })}>
          {(parts) => <RecordDialog parts={parts} onClose={() => setUrl({ job: "" })} />}
        </JobRecord>
      ) : null}
    </>
  );
}

/** Queue one goal of a live worker's catalogue with its NAME=value parameters, one per line. */
function RunGoal({
  open,
  onOpenChange,
  gpuLive,
  onQueued,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  gpuLive: boolean;
  onQueued: (id: string) => void;
}) {
  const t = useTranslations("jobs");
  const common = useTranslations("common");
  const notify = useNotify();
  const faultOf = useFault();
  const goals = useQuery({
    queryKey: KEYS.goals,
    queryFn: () => api<Goal[]>("/jobs/goals"),
    select: (rows) => rows.filter((one) => !one.dataset && !one.import),
  });
  const [picked, setPicked] = useState<Goal | null>(null);
  const [params, setParams] = useState("");
  const lines = useMemo(() => params.split("\n").map((one) => one.trim()).filter(Boolean), [params]);
  const run = useMutation({
    mutationFn: () => api<Job>("/jobs", { method: "POST", json: { goal: picked?.goal, params: lines } }),
    onSuccess: (job) => {
      notify.done(t("queued", { goal: job.goal }));
      onOpenChange(false);
      onQueued(job.id);
    },
    onError: shownInline,
  });
  const loose = run.error instanceof ApiError && run.error.code === "VALIDATION_FAILED";
  const add = (name: string) => setParams((held) => `${held.trim() ? `${held.trimEnd()}\n` : ""}${name}=`);
  return (
    <LayerDialog.Root open={open} onOpenChange={onOpenChange} dismissDisabled={run.isPending}>
      <LayerDialog.Content size="lg" closeLabel={common("close")}>
        <LayerDialog.Title>{t("runTitle")}</LayerDialog.Title>
        <LayerDialog.Description>{t("runLead")}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            {goals.data && goals.data.length === 0 ? (
              <Banner variant="alert" icon={<WarningCircleIcon weight="fill" />} title={t("goalsNone")} description={t("goalsNoneHint")} />
            ) : null}
            <Combobox
              items={goals.data ?? []}
              value={picked}
              onValueChange={(next) => setPicked((next as Goal | null) ?? null)}
              itemToStringLabel={(one: Goal) => one.goal}
              isItemEqualToValue={(one: Goal, other: Goal) => one.goal === other.goal}
              filter={(one: Goal, typed: string) => fold(`${one.goal} ${one.group} ${one.description}`).includes(fold(typed.trim()))}
              label={t("goal")}
              disabled={goals.isPending || (goals.data ?? []).length === 0}
            >
              <Combobox.TriggerValue className="w-full font-mono" placeholder={t("goalPick")} />
              <Combobox.Content>
                <Combobox.Input placeholder={common("search")} aria-label={t("goal")} />
                <Combobox.Empty>{common("noMatch")}</Combobox.Empty>
                <Combobox.List>
                  {(one: Goal) => (
                    <Combobox.Item key={one.goal} value={one}>
                      <span className="flex min-w-0 flex-col">
                        <span className="font-mono text-sm">{one.goal}</span>
                        <span className="truncate text-sm text-kumo-subtle">{one.description}</span>
                      </span>
                    </Combobox.Item>
                  )}
                </Combobox.List>
              </Combobox.Content>
            </Combobox>
            {picked ? (
              <div className="flex flex-col gap-1 text-sm text-kumo-subtle">
                <span>{picked.description}</span>
                <span>
                  {picked.gpu ? (gpuLive ? t("needsGpu") : t("needsGpuNone")) : t("cpuIsEnough")} · {t("onWorkers", { names: picked.workers.join(", ") })}
                </span>
              </div>
            ) : null}
            <Textarea
              label={t("params")}
              description={t("paramsHint")}
              error={loose ? t("paramsInvalid") : undefined}
              className="w-full font-mono"
              rows={4}
              value={params}
              onChange={(event) => setParams(event.target.value)}
            />
            {picked && picked.params.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm text-kumo-subtle">{t("paramsUsual")}</span>
                {picked.params.map((name) => (
                  <Button key={name} size="xs" variant="secondary" className="font-mono" onClick={() => add(name)}>
                    {name}
                  </Button>
                ))}
              </div>
            ) : null}
            <p className="m-0 font-mono text-sm text-kumo-subtle">{picked ? ["make", picked.goal, ...lines].join(" ") : null}</p>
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

/** Jobs of the repo's make goals, run by the live workers, newest first (KEHOACH 10.9, 10.12). */
export default function JobsPage() {
  return (
    <Suspense>
      <Jobs />
    </Suspense>
  );
}
