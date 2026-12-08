"use client";

import { Banner, Button, LayerCard, LayerDialog, Select } from "@cloudflare/kumo";
import { ArrowRightIcon, PlayIcon, StopIcon, TranslateIcon, UploadSimpleIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import { Suspense, useEffect, useState, type ReactNode } from "react";

import { CHIP_NAME } from "@/components/devices/shared";
import {
  JOB_STATUSES,
  JobStatePill,
  runDay,
  stillGoing,
  useModelName,
  useRanFor,
  useStepName,
  type Chain,
  type ChainDetail,
} from "@/components/jobs/progress";
import { PackageLabels, PackagePicker, UploadPackage, useDetectPackages } from "@/components/jobs/detect-packages";
import { TrainingRun } from "@/components/jobs/training-run";
import { useLiveWorkers, type Worker } from "@/components/jobs/workers";
import { BatchButton } from "@/components/tables/batch";
import { DataTable, type Column } from "@/components/tables/data-table";
import { Failed } from "@/components/ui/failed";
import { FilterBar, useSettled } from "@/components/ui/filter-bar";
import { shownInline, useNotify } from "@/components/ui/notify";
import { Facts, PageHeader, PageLayout, RecordDialog, useDeskOnly } from "@/components/ui/page";
import { StatePill } from "@/components/ui/pill";
import { SkeletonLine } from "@/components/ui/skeleton";
import { api } from "@/lib/api";
import { useFault } from "@/lib/fault";
import type { Page } from "@/lib/socket";
import { useUrlState } from "@/lib/url-state";

/** The model a branch deploys, as models.lock.json and the branch's meta.json give it (KEHOACH 10.9). */
interface Deployed {
  run: string;
  row?: string;
  word?: string;
  /** The package a model that learns from one learnt from, as detect. */
  package?: string;
  classes?: number;
  valImages?: number;
  /** mAP50-95 of the int8 model on val. */
  map50_95?: number;
}

/** A model a live worker can train, as the catalogue's chain for it offers it. */
interface Model {
  chain: string;
  model: string;
  gpu: boolean;
  fixed: string[];
  steps: { goal: string; deploys: boolean; ladder?: boolean; app?: boolean }[];
  deployed: Deployed | null;
  data: { split: string; files: { file: string; clips: number; hours: number }[] } | null;
  /** Web datasets flagged "Dùng để học" for this model, which a retrain joins; null when its chain has no join. */
  joins: { datasets: number; items: number; roomSeen: boolean; testBoards: string[] } | null;
  chips: { default: string; names: string[] };
  /** The package kind the chain reads, as "detect"; empty when it reads none. */
  package: string;
  workers: string[];
}

interface Counts {
  all: number;
  byStatus: Record<string, number>;
  byChain: Record<string, number>;
}

const kPage = 50;
const kRereadMs = 5_000;
const kCardSkeletons = 2;
const SETS = ["train", "val", "test"] as const;
const DEFAULTS = { q: "", status: "", run: "", model: "" };
const kTrainedShown = 3;
const KEYS = { list: ["chains", "list"] as const, counts: ["chains", "counts"] as const, models: ["chains", "catalogue"] as const };

/** Clips and hours of a split's files, summed by the set each file's name starts with. */
function setsOf(files: { file: string; clips: number; hours: number }[]) {
  return SETS.map((set) => {
    const mine = files.filter((one) => one.file.startsWith(set));
    return { set, clips: mine.reduce((sum, one) => sum + one.clips, 0), hours: mine.reduce((sum, one) => sum + one.hours, 0) };
  }).filter((one) => one.clips > 0);
}

/** One column of a model's block: a small label, the figure that matters, a line under it. */
function Panel({ label, value, detail }: { label: string; value: ReactNode; detail?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-sm text-kumo-subtle">{label}</span>
      <span className="text-lg font-semibold">{value}</span>
      {detail ? <span className="text-sm text-kumo-subtle">{detail}</span> : null}
    </div>
  );
}

/** What the board runs of a model: the day its run was made, its int8 row, and for a model learnt from a package that
 *  package, its classes and its int8 mAP on val. */
function OnBoard({ deployed }: { deployed: Deployed | null }) {
  const t = useTranslations("training");
  const format = useFormatter();
  if (!deployed) {
    return <Panel label={t("onBoard")} value={t("onBoardNone")} />;
  }
  const day = runDay(deployed.run);
  const lines = [
    deployed.row ? t("onBoardRow", { row: deployed.row }) : null,
    deployed.package ? t("onBoardPackage", { name: deployed.package, classes: deployed.classes ?? 0 }) : null,
    deployed.map50_95 !== undefined
      ? t("onBoardMap", { map: format.number(deployed.map50_95, { maximumFractionDigits: 3 }), images: deployed.valImages ?? 0 })
      : null,
  ].filter(Boolean);
  return (
    <Panel
      label={t("onBoard")}
      value={day ? format.dateTime(day, { dateStyle: "medium" }) : deployed.run}
      detail={lines.length > 0 ? lines.map((line) => <span key={line} className="block">{line}</span>) : undefined}
    />
  );
}

/** What a model learns from: the split its config names, or for a model learnt from a package, the packages uploaded and
 *  the button that uploads one, so a new .pt is one click from its card (KEHOACH 10.9). */
function LearnsFrom({ model, onUpload }: { model: Model; onUpload: () => void }) {
  const t = useTranslations("training");
  const format = useFormatter();
  const packages = useDetectPackages();
  if (model.package) {
    const rows = packages.data?.rows ?? [];
    return (
      <div className="flex min-w-0 flex-col gap-1">
        <span className="text-sm text-kumo-subtle">{t("packagesLabel")}</span>
        <span className="text-lg font-semibold">{rows.length > 0 ? t("packagesCount", { count: packages.data?.total ?? rows.length }) : t("packagesNone")}</span>
        {rows[0] ? <span className="truncate text-sm text-kumo-subtle">{t("packagesNewest", { name: rows[0].name })}</span> : null}
        <Button size="sm" variant="secondary" icon={UploadSimpleIcon} className="mt-1 self-start" onClick={onUpload}>
          {t("packageUpload")}
        </Button>
      </div>
    );
  }
  const sets = model.data ? setsOf(model.data.files) : [];
  const trainSet = sets.find((one) => one.set === "train");
  const joins = model.joins;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Panel
        label={model.data ? t("dataOf", { split: model.data.split }) : t("data")}
        value={trainSet ? t("trainHours", { hours: format.number(trainSet.hours, { maximumFractionDigits: 1 }) }) : t("dataNone")}
        detail={sets.length > 0 ? sets.map((one) => t(`set_${one.set}`, { clips: format.number(one.clips) })).join(" · ") : undefined}
      />
      {joins ? (
        <span className={joins.datasets > 0 ? "text-sm font-medium" : "text-sm text-kumo-subtle"}>
          {joins.datasets > 0 ? t("joinsCount", { datasets: joins.datasets, items: format.number(joins.items) }) : t("joinsNone")}
        </span>
      ) : null}
      {joins?.roomSeen ? <span className="text-sm text-pretty text-kumo-danger">{t("joinsRoomSeen", { boards: joins.testBoards.join(", ") })}</span> : null}
    </div>
  );
}

/** A model's run worth showing on its card: the one running, else the newest finished one with a red line for a failure
 *  after it; a cancelled try is a person's own and stays in the list below (KEHOACH 10.9). */
function RunPanel({ runs, done, now }: { runs: Chain[]; done: Chain | undefined; now: number }) {
  const t = useTranslations("training");
  const format = useFormatter();
  const ranFor = useRanFor();
  const stepName = useStepName();
  const at = (row: Chain) => format.dateTime(new Date(row.finishedAt ?? row.createdAt), { dateStyle: "short", timeStyle: "short" });
  const going = runs.find(stillGoing);
  const shown = going ?? done ?? runs.find((one) => one.status === "FAILED");
  const failedAfter = !going && done ? runs.find((one) => one.status === "FAILED" && one.createdAt > done.createdAt) : undefined;
  if (!shown) {
    return <Panel label={t("latest")} value={t("latestNone")} />;
  }
  const step = (row: Chain) => (row.current ? t("atStep", { step: row.current.step + 1, steps: row.steps, name: stepName(row.current.goal) }) : null);
  return (
    <Panel
      label={t("latest")}
      value={<JobStatePill status={shown.status} />}
      detail={
        <>
          <span className="block">{[step(shown), at(shown), ranFor(shown, now)].filter(Boolean).join(" · ")}</span>
          {failedAfter ? <span className="block text-kumo-danger">{t("failedAfter", { step: step(failedAfter) ?? "", at: at(failedAfter) })}</span> : null}
        </>
      }
    />
  );
}

/** One model: what the board runs, what it learns from, its run, and the button to train it again. */
function ModelBlock({
  model,
  runs,
  now,
  onTrain,
  onWatch,
  onAll,
  onUpload,
}: {
  model: Model;
  runs: Chain[];
  now: number;
  onTrain: () => void;
  onWatch: (id: string) => void;
  onAll: () => void;
  onUpload: () => void;
}) {
  const t = useTranslations("training");
  const modelName = useModelName();
  const done = useQuery({
    queryKey: [...KEYS.list, `chain=${model.chain}&status=DONE&trained`],
    queryFn: () => api<Page<Chain>>(`/chains?chain=${encodeURIComponent(model.chain)}&status=DONE&take=${kTrainedShown}`),
  });
  const going = runs.find(stillGoing);
  return (
    <LayerCard>
      <LayerCard.Secondary className="justify-between">
        <span className="font-medium">
          {modelName(model.model)}
          {model.deployed?.word ? <span className="ms-2 font-normal text-kumo-subtle">“{model.deployed.word}”</span> : null}
        </span>
        {going ? (
          <Button size="sm" variant="secondary" icon={ArrowRightIcon} onClick={() => onWatch(going.id)}>
            {t("watch")}
          </Button>
        ) : (
          <Button size="sm" variant="secondary" icon={PlayIcon} onClick={onTrain}>
            {t("trainAgain")}
          </Button>
        )}
      </LayerCard.Secondary>
      <LayerCard.Primary className="grid gap-6 md:grid-cols-3">
        <OnBoard deployed={model.deployed} />
        <LearnsFrom model={model} onUpload={onUpload} />
        <RunPanel runs={runs} done={done.data?.rows[0]} now={now} />
        <Trained model={model} done={done.data} onWatch={onWatch} onAll={onAll} />
      </LayerCard.Primary>
    </LayerCard>
  );
}

/** A model's trained versions, its chain's finished runs, newest first; each opens its run in place (KEHOACH 10.12). */
function Trained({ model, done, onWatch, onAll }: { model: Model; done: Page<Chain> | undefined; onWatch: (id: string) => void; onAll: () => void }) {
  const t = useTranslations("training");
  const format = useFormatter();
  const rows = done?.rows ?? [];
  if (rows.length === 0) {
    return null;
  }
  const valueOf = (params: string[], name: string) => params.find((one) => one.startsWith(`${name}=`))?.slice(name.length + 1);
  return (
    <div className="flex min-w-0 flex-col gap-1 md:col-span-3">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-sm text-kumo-subtle">{t("trained")}</span>
        {(done?.total ?? 0) > rows.length ? (
          <Button size="sm" variant="ghost" onClick={onAll}>
            {t("trainedAll", { count: done?.total ?? 0 })}
          </Button>
        ) : null}
      </div>
      <ul className="m-0 flex list-none flex-col divide-y divide-kumo-hairline rounded-lg border border-kumo-hairline p-0">
        {rows.map((one) => {
          const chip = valueOf(one.params, "SRPIPE_CHIP") ?? model.chips.default;
          const row = valueOf(one.params, "ROW");
          return (
            <li key={one.id}>
              <button type="button" className="flex min-h-11 w-full items-center gap-3 px-3 py-2 text-start hover:bg-kumo-tint" onClick={() => onWatch(one.id)}>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-medium">{format.dateTime(new Date(one.finishedAt ?? one.createdAt), { dateStyle: "medium", timeStyle: "short" })}</span>
                  <span className="truncate text-sm text-kumo-subtle">{[CHIP_NAME[chip] ?? chip, row ? t("onBoardRow", { row }) : null, one.run?.split("/").at(-1)].filter(Boolean).join(" · ")}</span>
                </span>
                <ArrowRightIcon size={16} className="shrink-0 text-kumo-subtle" aria-hidden />
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Training() {
  const t = useTranslations("training");
  const jobs = useTranslations("jobs");
  const format = useFormatter();
  const ranFor = useRanFor();
  const modelName = useModelName();
  const stepName = useStepName();
  const [url, setUrl] = useUrlState(DEFAULTS);
  const [typed, setTyped] = useState(url.q);
  const settled = useSettled(typed.trim());
  const [training, setTraining] = useState<Model | null>(null);
  const deskOnly = useDeskOnly(t("trainAgain"), t("deskOnly"));
  const [now, setNow] = useState(() => Date.now());
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    if (settled !== url.q) {
      setUrl({ q: settled });
    }
  }, [settled, url.q, setUrl]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const models = useQuery({ queryKey: KEYS.models, queryFn: () => api<Model[]>("/chains/catalogue"), refetchInterval: kRereadMs });
  const key = new URLSearchParams(
    Object.entries({ search: url.q, status: url.status, chain: url.model }).filter(([, value]) => value !== ""),
  ).toString();
  const runs = useInfiniteQuery({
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
  const recent = useQuery({
    queryKey: [...KEYS.list, "recent"],
    queryFn: () => api<Page<Chain>>(`/chains?take=${kPage}`),
    refetchInterval: (query) => (query.state.data?.rows.some(stillGoing) ? kRereadMs : false),
  });
  const live = useLiveWorkers();
  const rows = runs.data?.pages.flatMap((page) => page.rows);
  const first = runs.data?.pages[0];
  const none = counts.data?.all === 0;
  const runsOf = (chain: string) => recent.data?.rows.filter((row) => row.chain === chain) ?? [];
  const [uploading, setUploading] = useState(false);

  const columns: Column<Chain>[] = [
    {
      id: "model",
      header: t("model"),
      priority: 1,
      truncate: true,
      card: (row) => modelName(row.chain),
      cell: (row) => <span className="truncate font-medium">{modelName(row.chain)}</span>,
    },
    { id: "status", header: jobs("status"), priority: 1, cell: (row) => <JobStatePill status={row.status} /> },
    {
      id: "step",
      header: t("stepColumn"),
      priority: 2,
      truncate: true,
      cell: (row) =>
        row.current ? (
          <span className="truncate">{t("atStep", { step: row.current.step + 1, steps: row.steps, name: stepName(row.current.goal) })}</span>
        ) : (
          <span className="text-kumo-subtle">{t("allDone", { steps: row.steps })}</span>
        ),
    },
    { id: "host", header: t("machine"), priority: 3, cell: (row) => row.host ?? <span className="text-kumo-subtle">{t("machineNone")}</span> },
    {
      id: "created",
      header: jobs("created"),
      priority: 1,
      cell: (row) => <span className="whitespace-nowrap tabular-nums">{format.dateTime(new Date(row.createdAt), { dateStyle: "short", timeStyle: "short" })}</span>,
    },
    { id: "ran", header: jobs("ran"), priority: 2, numeric: true, cell: (row) => ranFor(row, now) ?? "" },
  ];

  const machine =
    live === undefined || (live.length === 0 && models.data?.length === 0) ? undefined : live.length === 0 ? (
      <StatePill tone="bad">{t("noMachine")}</StatePill>
    ) : (
      live.map((one) => (
        <StatePill key={one.name} tone="good">
          {one.gpu ? t("machineGpu", { name: one.name }) : one.name}
        </StatePill>
      ))
    );

  return (
    <>
      <PageHeader title={t("title")} description={t("lead")} meta={machine} />
      <PageLayout>
        <div className="flex flex-col gap-4">
          {models.isError ? (
            <Failed onRetry={() => void models.refetch()} />
          ) : models.isPending ? (
            Array.from({ length: kCardSkeletons }, (_, at) => (
              <LayerCard key={at}>
                <LayerCard.Primary className="grid gap-6 md:grid-cols-3">
                  <SkeletonLine minWidth={40} maxWidth={70} />
                  <SkeletonLine minWidth={40} maxWidth={70} />
                  <SkeletonLine minWidth={40} maxWidth={70} />
                </LayerCard.Primary>
              </LayerCard>
            ))
          ) : models.data.length === 0 ? (
            <Banner variant="default" icon={<WarningCircleIcon weight="fill" />} title={t("noWorker")} description={t("noWorkerHint")} />
          ) : (
            models.data.map((model) => (
              <ModelBlock
                key={model.chain}
                model={model}
                runs={runsOf(model.chain)}
                now={now}
                onTrain={() => deskOnly.run(() => setTraining(model))}
                onWatch={(run) => setUrl({ run })}
                onAll={() => setUrl({ model: model.chain, status: "DONE" })}
                onUpload={() => setUploading(true)}
              />
            ))
          )}
        </div>
        <section className="mt-4 flex flex-col gap-3">
          <h2 className="m-0 text-base font-semibold">{t("runsTitle")}</h2>
          {none && !key ? (
            <p className="m-0 text-kumo-subtle">{t("emptyLine")}</p>
          ) : (
            <>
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
                  {
                    key: "model",
                    label: t("model"),
                    value: url.model,
                    onChange: (next) => setUrl({ model: next }),
                    items: { "": t("modelAll"), ...Object.fromEntries((models.data ?? []).map((one) => [one.chain, modelName(one.model)])) },
                    counts: counts.data ? { "": counts.data.all, ...counts.data.byChain } : undefined,
                  },
                ]}
              />
              <DataTable
                id="training"
                columns={columns}
                rows={rows}
                keyOf={(row) => row.id}
                pending={runs.isPending}
                failed={runs.isError}
                onRetry={() => void runs.refetch()}
                onRowClick={(row) => setUrl({ run: row.id })}
                selectable
                chosen={chosen}
                onChosenChange={setChosen}
                bulk={(picked) => {
                  const going = picked.filter((row) => (row.status === "WAITING" || row.status === "QUEUED" || row.status === "RUNNING")).map((row) => row.id);
                  return going.length > 0 ? (
                    <BatchButton
                      path="/chains/cancel-many"
                      ids={going}
                      variant="secondary-destructive"
                      icon={StopIcon}
                      label={t("cancelMany", { count: going.length })}
                      confirm={{ title: t("cancelManyTitle", { count: going.length }), warn: t("cancelManyWarn"), action: t("cancelMany", { count: going.length }) }}
                      invalidate={[["chains"], ["jobs"]]}
                      said={(count) => t("cancelledMany", { count })}
                      onDone={() => setChosen(new Set())}
                    />
                  ) : (
                    <span className="text-sm text-kumo-subtle">{t("cancelNone")}</span>
                  );
                }}
                empty={t("noMatch")}
                cardLead="model"
                cardTrailing="status"
                paging={
                  first
                    ? {
                        shown: rows?.length ?? 0,
                        total: first.total,
                        exact: first.totalIsExact,
                        onMore: runs.hasNextPage ? () => void runs.fetchNextPage() : undefined,
                        loading: runs.isFetchingNextPage,
                      }
                    : undefined
                }
              />
            </>
          )}
        </section>
      </PageLayout>
      {deskOnly.sheet}
      {uploading ? <UploadPackage onClose={() => setUploading(false)} onDone={() => undefined} /> : null}
      {training ? (
        <TrainAgain model={training} live={live ?? []} onOpenChange={(open) => (open ? null : setTraining(null))} onStarted={(run) => setUrl({ run })} />
      ) : null}
      {url.run ? (
        <TrainingRun id={url.run} onOpen={(run) => setUrl({ run })}>
          {(parts) => <RecordDialog parts={parts} onClose={() => setUrl({ run: "" })} />}
        </TrainingRun>
      ) : null}
    </>
  );
}

/** Train a model again with its chain as the catalogue fixes it; only the chip is chosen (KEHOACH 10.9). */
function TrainAgain({
  model,
  live,
  onOpenChange,
  onStarted,
}: {
  model: Model;
  live: Worker[];
  onOpenChange: (open: boolean) => void;
  onStarted: (id: string) => void;
}) {
  const t = useTranslations("training");
  const common = useTranslations("common");
  const modelName = useModelName();
  const stepName = useStepName();
  const notify = useNotify();
  const faultOf = useFault();
  const [chip, setChip] = useState(model.chips.default);
  const [pack, setPack] = useState("");
  const [uploading, setUploading] = useState(false);
  const [labelling, setLabelling] = useState(false);
  const picked = useDetectPackages().data?.rows.find((one) => one.name === pack);
  const ownChip = chip === model.chips.default;
  const joins = model.joins;
  const steps = model.steps.filter((step) => (ownChip || !step.deploys) && (!step.app || (joins?.datasets ?? 0) > 0));
  const machines = live.filter((one) => model.workers.includes(one.name));
  const row = model.fixed.find((one) => one.startsWith("ROW="))?.slice("ROW=".length);
  const hasRow = row !== undefined || model.steps.some((step) => step.ladder);
  const start = useMutation({
    mutationFn: () =>
      api<ChainDetail>("/chains", {
        method: "POST",
        json: { chain: model.chain, chip, ...(model.package && pack ? { params: [`SET=package=${model.package}/${pack}`] } : {}) },
      }),
    onSuccess: (chain) => {
      notify.done(t("started", { model: modelName(model.model) }));
      onOpenChange(false);
      onStarted(chain.id);
    },
    onError: shownInline,
  });
  return (
    <LayerDialog.Root open onOpenChange={onOpenChange} dismissDisabled={start.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("trainTitle", { model: modelName(model.model) })}</LayerDialog.Title>
        <LayerDialog.Description>{t("trainLead")}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            <Select
              label={t("chip")}
              value={chip}
              onValueChange={(next) => setChip(String(next ?? model.chips.default))}
              items={Object.fromEntries(model.chips.names.map((name) => [name, CHIP_NAME[name] ?? name]))}
              className="w-full"
            />
            {model.package ? (
              <div className="flex flex-col gap-2">
                <PackagePicker value={pack} onChange={setPack} />
                <p className="m-0 text-sm text-pretty text-kumo-subtle">{t("packageHint")}</p>
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" size="sm" icon={UploadSimpleIcon} onClick={() => setUploading(true)}>
                    {t("packageUpload")}
                  </Button>
                  {picked ? (
                    <Button variant="ghost" size="sm" icon={TranslateIcon} onClick={() => setLabelling(true)}>
                      {t("labelsEdit")}
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : null}
            <ol className="m-0 flex list-none flex-col gap-1 p-0">
              {steps.map((step, at) => (
                <li key={step.goal} className="flex items-center gap-3">
                  <span className="w-5 text-end text-kumo-subtle tabular-nums">{at + 1}</span>
                  <span>{stepName(step.goal)}</span>
                </li>
              ))}
            </ol>
            {ownChip ? null : <p className="m-0 text-sm text-kumo-subtle">{t("otherChip", { chip: CHIP_NAME[chip] ?? chip })}</p>}
            {joins && joins.datasets > 0 ? (
              <p className="m-0 text-sm text-pretty">{t("joinsCount", { datasets: joins.datasets, items: joins.items })}</p>
            ) : null}
            {joins?.roomSeen ? (
              <Banner
                variant="alert"
                icon={<WarningCircleIcon weight="fill" />}
                title={t("joinsRoomSeenTitle")}
                description={t("joinsRoomSeen", { boards: joins.testBoards.join(", ") })}
              />
            ) : null}
            <Facts
              rows={[
                ...(hasRow ? ([[t("row"), row ?? t("rowNotYet")]] as [string, string][]) : []),
                [t("machine"), machines.length > 0 ? machines.map((one) => `${one.name}${one.gpu ? " (GPU)" : ""}`).join(", ") : t("machineNoneFits")],
              ]}
            />
            {start.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(start.error)} /> : null}
            {uploading ? <UploadPackage onClose={() => setUploading(false)} onDone={setPack} /> : null}
            {labelling && picked ? <PackageLabels pack={picked} onClose={() => setLabelling(false)} /> : null}
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary loading={start.isPending} disabled={machines.length === 0} onClick={() => start.mutate()}>
            {t("startSubmit")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}

/** Each model a worker can train, what the board runs of it, what it learns from, and its runs (KEHOACH 10.9, 10.12). */
export default function TrainingPage() {
  return (
    <Suspense>
      <Training />
    </Suspense>
  );
}
