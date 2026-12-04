"use client";

import { Button, Input, LayerCard } from "@cloudflare/kumo";
import {
  ArrowCounterClockwiseIcon,
  CheckCircleIcon,
  CircleIcon,
  CircleNotchIcon,
  MinusCircleIcon,
  PauseCircleIcon,
  StopIcon,
  XCircleIcon,
  type Icon,
} from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";

import { CHIP_NAME } from "@/components/devices/shared";
import { LadderTable } from "@/components/jobs/ladder";
import { LogStream } from "@/components/jobs/log-stream";
import {
  JobStatePill,
  runDay,
  stillGoing,
  useModelName,
  useRanFor,
  useStepName,
  type ChainDetail,
  type ChainStep,
  type JobStatus,
} from "@/components/jobs/progress";
import { useCrumb } from "@/components/nav/breadcrumb";
import { ReleaseTarget } from "@/components/releases/shared";
import { Failed } from "@/components/ui/failed";
import { useNotify } from "@/components/ui/notify";
import { AsideCard, Facts, PageHeader, PageLayout } from "@/components/ui/page";
import { StatePill } from "@/components/ui/pill";
import { SkeletonLine } from "@/components/ui/skeleton";
import { Link, useRouter } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { cn } from "@/lib/cn";

const kReadMs = 2_000;
const kFactRows = 7;
const kStepRows = 4;

const MARK: Record<JobStatus, { icon: Icon; tone: string; spin?: boolean }> = {
  DONE: { icon: CheckCircleIcon, tone: "text-kumo-success" },
  RUNNING: { icon: CircleNotchIcon, tone: "text-kumo-link", spin: true },
  CANCELLING: { icon: CircleNotchIcon, tone: "text-kumo-warning", spin: true },
  QUEUED: { icon: CircleIcon, tone: "text-kumo-inactive" },
  WAITING: { icon: PauseCircleIcon, tone: "text-kumo-warning" },
  FAILED: { icon: XCircleIcon, tone: "text-kumo-danger" },
  CANCELLED: { icon: MinusCircleIcon, tone: "text-kumo-inactive" },
};

/** The value a step waits for, typed when the chain has no int8 rows to pick from. */
function GiveValues({ chainId, step }: { chainId: string; step: ChainStep }) {
  const t = useTranslations("training");
  const notify = useNotify();
  const cache = useQueryClient();
  const [values, setValues] = useState<Record<string, string>>({});
  const filled = step.needs.every((name) => (values[name] ?? "").trim() !== "");
  const give = useMutation({
    mutationFn: () =>
      api<ChainDetail>(`/chains/${chainId}/values`, { method: "POST", json: { params: step.needs.map((name) => `${name}=${(values[name] ?? "").trim()}`) } }),
    onSuccess: (next) => {
      cache.setQueryData(["chains", chainId], next);
      notify.done(t("goesOn"));
    },
    onError: notify.failed,
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (filled) {
      give.mutate();
    }
  };
  return (
    <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
      {step.needs.map((name) => (
        <Input
          key={name}
          aria-label={name}
          placeholder={name}
          className="w-40 font-mono"
          value={values[name] ?? ""}
          onChange={(event) => setValues((held) => ({ ...held, [name]: event.target.value }))}
        />
      ))}
      <Button type="submit" variant="primary" loading={give.isPending} disabled={!filled}>
        {t("goOn")}
      </Button>
    </form>
  );
}

/** The releases a run's release step sent, each leading to its page; a line until the step has run (KEHOACH 10.9, 10.12). */
function Releases({ chain }: { chain: ChainDetail }) {
  const t = useTranslations("training");
  const releases = useTranslations("releases");
  return (
    <LayerCard>
      <LayerCard.Secondary>
        <span>{t("releasesTitle")}</span>
      </LayerCard.Secondary>
      <LayerCard.Primary className="flex flex-col p-0">
        {chain.releases.length === 0 ? (
          <p className="m-0 px-4 py-3 text-sm text-pretty text-kumo-subtle">{t("releasesNone")}</p>
        ) : (
          chain.releases.map((one) => (
            <Link
              key={one.id}
              href={`/releases/${one.id}`}
              className="flex min-h-11 items-center justify-between gap-3 border-b border-kumo-hairline px-4 py-3 last:border-0 hover:bg-kumo-tint"
            >
              <span className="flex min-w-0 flex-col">
                <span className="truncate font-mono font-medium">{one.version}</span>
                <span className="text-sm text-kumo-subtle">
                  {`${releases(`kind_${one.kind}`)} · `}
                  <ReleaseTarget chip={one.chip} board={one.board} />
                </span>
              </span>
              {one.madeHere ? null : <StatePill>{t("releaseFound")}</StatePill>}
            </Link>
          ))
        )}
      </LayerCard.Primary>
    </LayerCard>
  );
}

/** One training run: its steps by name with time and state, the int8 rows to pick at the row step (KEHOACH 10.9, 10.12). */
export default function TrainingRunPage() {
  const t = useTranslations("training");
  const jobs = useTranslations("jobs");
  const common = useTranslations("common");
  const format = useFormatter();
  const ranFor = useRanFor();
  const modelName = useModelName();
  const stepName = useStepName();
  const router = useRouter();
  const notify = useNotify();
  const cache = useQueryClient();
  const { id } = useParams<{ id: string }>();
  const [now, setNow] = useState(() => Date.now());
  const [logOf, setLogOf] = useState<string | null>(null);
  const chain = useQuery({
    queryKey: ["chains", id],
    queryFn: () => api<ChainDetail>(`/chains/${id}`),
    refetchInterval: (query) => (query.state.data && stillGoing(query.state.data) ? kReadMs : false),
  });
  const held = chain.data;
  useCrumb(held ? modelName(held.chain) : undefined);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const cancel = useMutation({
    mutationFn: () => api<ChainDetail>(`/chains/${id}/cancel`, { method: "POST" }),
    onSuccess: (next) => {
      cache.setQueryData(["chains", id], next);
      notify.done(next.status === "CANCELLED" ? t("cancelled") : t("cancelling"));
    },
    onError: notify.failed,
  });
  const retry = useMutation({
    mutationFn: () => api<ChainDetail>(`/chains/${id}/retry`, { method: "POST" }),
    onSuccess: (next) => {
      notify.done(t("retried", { name: stepName(next.stepRows[0]?.goal ?? "") }));
      router.push(`/training/${next.id}`);
    },
    onError: notify.failed,
  });
  const pick = useMutation({
    mutationFn: (row: string) => api<ChainDetail>(`/chains/${id}/values`, { method: "POST", json: { params: [`ROW=${row}`] } }),
    onSuccess: (next, row) => {
      cache.setQueryData(["chains", id], next);
      notify.done(t("picked", { row }));
    },
    onError: notify.failed,
  });

  if (chain.isError) {
    return (
      <>
        <PageHeader title={t("title")} />
        <Failed onRetry={() => void chain.refetch()} />
      </>
    );
  }

  const stamp = (at: string | null) => (at ? format.dateTime(new Date(at), { dateStyle: "short", timeStyle: "short" }) : common("empty"));
  const steps = held?.stepRows ?? [];
  const active = held ? held.status === "WAITING" || held.status === "QUEUED" || held.status === "RUNNING" : false;
  const waiting = active ? steps.find((one) => one.status === "WAITING") : undefined;
  const given = Object.fromEntries((held?.params ?? []).map((param) => [param.slice(0, param.indexOf("=")), param.slice(param.indexOf("=") + 1)]));
  const logged = steps.find((one) => one.id === logOf);
  const runName = held?.run?.split("/").at(-1) ?? null;
  const runAt = held?.run ? runDay(held.run) : null;
  return (
    <>
      <PageHeader
        title={held ? modelName(held.chain) : t("title")}
        meta={held ? <JobStatePill status={held.status} /> : undefined}
        actions={
          held ? (
            active ? (
              <Button variant="secondary-destructive" icon={StopIcon} loading={cancel.isPending} onClick={() => cancel.mutate()}>
                {t("cancel")}
              </Button>
            ) : held.status === "FAILED" || held.status === "CANCELLED" ? (
              <Button variant="secondary" icon={ArrowCounterClockwiseIcon} loading={retry.isPending} onClick={() => retry.mutate()}>
                {t("retry")}
              </Button>
            ) : undefined
          ) : undefined
        }
      />
      <PageLayout
        aside={
          <AsideCard title={jobs("factsTitle")}>
            {held ? (
              <Facts
                rows={[
                  [t("machine"), held.host ?? t("machineNone")],
                  [t("chip"), CHIP_NAME[given.SRPIPE_CHIP ?? "esp32s3"] ?? given.SRPIPE_CHIP],
                  [t("row"), given.ROW ?? t("rowNotYet")],
                  [
                    t("run"),
                    runName ? (
                      <span key="r" className="font-mono text-sm break-all" title={held.run ?? undefined}>
                        {runAt ? `${format.dateTime(runAt, { dateStyle: "short" })} · ` : ""}
                        {runName}
                      </span>
                    ) : (
                      t("runNotYet")
                    ),
                  ],
                  [jobs("createdBy"), held.createdBy?.name ?? common("empty")],
                  [jobs("started"), stamp(held.startedAt)],
                  [jobs("ran"), ranFor(held, now) ?? common("empty")],
                  ...(held.retryOfId
                    ? ([
                        [
                          t("retryOf"),
                          <Link key="o" href={`/training/${held.retryOfId}`} className="text-kumo-link hover:underline">
                            {t("retryOfLink")}
                          </Link>,
                        ],
                      ] as [string, ReactNode][])
                    : []),
                ]}
              />
            ) : (
              <div className="flex flex-col gap-3">
                {Array.from({ length: kFactRows }, (_, at) => (
                  <SkeletonLine key={at} minWidth={30} maxWidth={60} />
                ))}
              </div>
            )}
          </AsideCard>
        }
      >
        <div className="flex flex-col gap-6">
          <LayerCard>
            <LayerCard.Secondary>
              <span>{t("stepsTitle")}</span>
            </LayerCard.Secondary>
            <LayerCard.Primary className="flex flex-col p-0">
              {held
                ? steps.map((step) => {
                    const mark = MARK[step.status];
                    const Mark = mark.icon;
                    return (
                      <div key={step.id} className="flex flex-col gap-3 border-b border-kumo-hairline px-4 py-3 last:border-0">
                        <div className="flex min-h-8 items-center gap-3">
                          <Mark size={20} weight="fill" className={cn("shrink-0", mark.tone, mark.spin && "animate-spin")} aria-hidden />
                          <span className="flex min-w-0 flex-1 flex-col">
                            <span className="font-medium">{stepName(step.goal)}</span>
                            {step.reason && step.status !== "DONE" ? (
                              <span className="text-sm text-kumo-subtle">{jobs(`reason_${step.reason}` as never)}</span>
                            ) : step.status === "WAITING" ? (
                              <span className="text-sm text-kumo-subtle">{t("waitsForRow")}</span>
                            ) : null}
                          </span>
                          <span className="shrink-0 text-sm text-kumo-subtle tabular-nums">{ranFor(step, now) ?? ""}</span>
                          {step.startedAt ? (
                            <Button size="sm" variant="ghost" onClick={() => setLogOf(logOf === step.id ? null : step.id)}>
                              {logOf === step.id ? t("logHide") : t("logShow")}
                            </Button>
                          ) : null}
                        </div>
                        {waiting?.id === step.id ? (
                          <div className="flex flex-col gap-2 ps-8">
                            {held.ladder.length > 0 ? (
                              <>
                                <span className="text-sm">{t("pickRow")}</span>
                                <LadderTable rows={held.ladder} onPick={(row) => pick.mutate(row)} picking={pick.isPending ? (pick.variables ?? null) : null} />
                              </>
                            ) : (
                              <GiveValues chainId={held.id} step={step} />
                            )}
                          </div>
                        ) : null}
                        {logged?.id === step.id ? (
                          <div className="flex flex-col gap-2 ps-8">
                            <LogStream key={step.id} jobId={step.id} going={stillGoing(step)} />
                            <Link href={`/jobs/${step.id}`} className="self-end text-sm text-kumo-link hover:underline">
                              {t("openJob")}
                            </Link>
                          </div>
                        ) : null}
                      </div>
                    );
                  })
                : Array.from({ length: kStepRows }, (_, at) => (
                    <div key={at} className="px-4 py-3">
                      <SkeletonLine minWidth={40} maxWidth={70} />
                    </div>
                  ))}
            </LayerCard.Primary>
          </LayerCard>
          {held && held.ladder.length > 0 && !waiting ? (
            <LayerCard>
              <LayerCard.Secondary>
                <span>{t("ladderTitle")}</span>
              </LayerCard.Secondary>
              <LayerCard.Primary>
                <LadderTable rows={held.ladder} />
              </LayerCard.Primary>
            </LayerCard>
          ) : null}
          {held && steps.some((one) => one.makesRelease) ? <Releases chain={held} /> : null}
        </div>
      </PageLayout>
    </>
  );
}
