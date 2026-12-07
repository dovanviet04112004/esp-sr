"use client";

import { Button, LayerCard } from "@cloudflare/kumo";
import { ArrowCounterClockwiseIcon, StopIcon } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useMemo, useState, type PointerEvent, type ReactNode } from "react";

import { LogStream } from "@/components/jobs/log-stream";
import { JobProgress, JobStatePill, stillGoing, useRanFor, type Job } from "@/components/jobs/progress";
import { useNotify } from "@/components/ui/notify";
import { AsideCard, Facts, PageLayout, useDeskOnly, type RecordParts } from "@/components/ui/page";
import { SkeletonLine } from "@/components/ui/skeleton";
import { Link } from "@/i18n/navigation";
import { api } from "@/lib/api";

const kReadMs = 2_000;
const kFactRows = 8;
const kCommitShown = 12;
const kPlotWidth = 300;
const kPlotHeight = 96;
// Room above and below the line, as a share of the measure's range, so its ends never touch the frame.
const kPlotPad = 0.08;
const kPercent = 100;

type MetricRow = Record<string, number>;

interface Series {
  name: string;
  points: { step: number; value: number }[];
}

function seriesOf(rows: MetricRow[]): Series[] {
  const names: string[] = [];
  for (const row of rows) {
    for (const name of Object.keys(row)) {
      if (name !== "step" && !names.includes(name)) {
        names.push(name);
      }
    }
  }
  return names.map((name) => ({
    name,
    points: rows.filter((row) => typeof row[name] === "number").map((row) => ({ step: row.step ?? 0, value: row[name] ?? 0 })),
  }));
}

/** One measure over the steps: a 2 px line in one axis, the value at the step under the pointer (KEHOACH 10.9). */
function MetricChart({ series }: { series: Series }) {
  const t = useTranslations("jobs");
  const format = useFormatter();
  const [at, setAt] = useState<number | null>(null);
  const { points } = series;
  const steps = points.map((one) => one.step);
  const values = points.map((one) => one.value);
  const [firstStep, lastStep] = [Math.min(...steps), Math.max(...steps)];
  const [low, high] = [Math.min(...values), Math.max(...values)];
  const span = high - low || Math.abs(high) || 1;
  const floor = low - span * kPlotPad;
  const ceiling = high + span * kPlotPad;
  const x = (step: number) => (lastStep === firstStep ? kPlotWidth / 2 : ((step - firstStep) / (lastStep - firstStep)) * kPlotWidth);
  const y = (value: number) => kPlotHeight - ((value - floor) / (ceiling - floor)) * kPlotHeight;
  const line = points.map((one, index) => `${index === 0 ? "M" : "L"}${x(one.step).toFixed(1)},${y(one.value).toFixed(1)}`).join(" ");
  const shown = points[at ?? points.length - 1];
  const number = (value: number) => format.number(value, { maximumSignificantDigits: 4 });
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const share = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
    const step = firstStep + share * (lastStep - firstStep);
    let nearest = 0;
    points.forEach((one, index) => {
      if (Math.abs(one.step - step) < Math.abs((points[nearest]?.step ?? 0) - step)) {
        nearest = index;
      }
    });
    setAt(nearest);
  };
  return (
    <figure className="m-0 flex flex-col gap-1">
      <figcaption className="flex items-baseline justify-between gap-2 text-sm">
        <span className="font-mono font-medium">{series.name}</span>
        {shown ? (
          <span className="text-kumo-subtle tabular-nums">{t("metricAt", { value: number(shown.value), step: shown.step })}</span>
        ) : null}
      </figcaption>
      <div className="relative h-24 touch-none" onPointerMove={move} onPointerLeave={() => setAt(null)}>
        <svg viewBox={`0 0 ${kPlotWidth} ${kPlotHeight}`} preserveAspectRatio="none" className="h-full w-full overflow-visible text-kumo-link" aria-hidden>
          <line x1={0} x2={kPlotWidth} y1={kPlotHeight} y2={kPlotHeight} className="stroke-kumo-hairline" strokeWidth={1} vectorEffect="non-scaling-stroke" />
          <path d={line} fill="none" stroke="currentColor" strokeWidth={2} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          {at !== null && shown ? (
            <line x1={x(shown.step)} x2={x(shown.step)} y1={0} y2={kPlotHeight} className="stroke-kumo-hairline" strokeWidth={1} vectorEffect="non-scaling-stroke" />
          ) : null}
        </svg>
        {shown ? (
          <span
            className="pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-kumo-base bg-kumo-brand"
            style={{ left: `${(x(shown.step) / kPlotWidth) * kPercent}%`, top: `${(y(shown.value) / kPlotHeight) * kPercent}%` }}
          />
        ) : null}
      </div>
      <span className="flex justify-between text-xs text-kumo-subtle tabular-nums">
        <span>{t("metricStep", { step: firstStep })}</span>
        <span>{number(low)} – {number(high)}</span>
        <span>{t("metricStep", { step: lastStep })}</span>
      </span>
    </figure>
  );
}

/** What a job reported through its METRIC lines, one chart a measure; nothing when it reported none (KEHOACH 10.9). */
export function JobMetrics({ jobId, going }: { jobId: string; going: boolean }) {
  const t = useTranslations("jobs");
  const metrics = useQuery({
    queryKey: ["jobs", jobId, "metrics"],
    queryFn: () => api<{ rows: MetricRow[] }>(`/jobs/${jobId}/metrics`),
    refetchInterval: going ? kReadMs : false,
  });
  const series = useMemo(() => seriesOf(metrics.data?.rows ?? []), [metrics.data]);
  if (series.length === 0) {
    return null;
  }
  return (
    <LayerCard>
      <LayerCard.Secondary>
        <span>{t("metricsTitle")}</span>
      </LayerCard.Secondary>
      <LayerCard.Primary className="grid gap-5 sm:grid-cols-2">
        {series.map((one) => (
          <MetricChart key={one.name} series={one} />
        ))}
      </LayerCard.Primary>
    </LayerCard>
  );
}

/** One job wherever it opens: its log as it is written, its command, machine and outcome on the right (KEHOACH 10.9, 10.12).
 *  @param onOpen leads to another job, as running this one again starts one
 */
export function JobRecord({ id, onOpen, children }: { id: string; onOpen: (id: string) => void; children: (parts: RecordParts) => ReactNode }) {
  const t = useTranslations("jobs");
  const common = useTranslations("common");
  const format = useFormatter();
  const ranFor = useRanFor();
  const notify = useNotify();
  const cache = useQueryClient();
  const [now, setNow] = useState(() => Date.now());
  const job = useQuery({
    queryKey: ["jobs", id],
    queryFn: () => api<Job>(`/jobs/${id}`),
    refetchInterval: (query) => (query.state.data && stillGoing(query.state.data) ? kReadMs : false),
  });
  const held = job.data;

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const cancel = useMutation({
    mutationFn: () => api<Job>(`/jobs/${id}/cancel`, { method: "POST" }),
    onSuccess: (next) => {
      cache.setQueryData(["jobs", id], next);
      void cache.invalidateQueries({ queryKey: ["jobs", "list"] });
      notify.done(next.status === "CANCELLED" ? t("cancelled") : t("cancelling"));
    },
    onError: notify.failed,
  });
  const again = useMutation({
    mutationFn: () => api<Job>("/jobs", { method: "POST", json: { goal: held?.goal, params: held?.params ?? [] } }),
    onSuccess: (next) => {
      void cache.invalidateQueries({ queryKey: ["jobs", "list"] });
      notify.done(t("queued", { goal: next.goal }));
      onOpen(next.id);
    },
    onError: notify.failed,
  });
  const deskOnly = useDeskOnly(t("again"), t("deskOnly"));

  if (job.isError) {
    return children({ title: t("title"), onRetry: () => void job.refetch(), error: job.error, body: null });
  }

  const stamp = (at: string | null) => (at ? format.dateTime(new Date(at), { dateStyle: "short", timeStyle: "medium" }) : common("empty"));
  const going = held ? stillGoing(held) : false;
  const facts = held ? (
    <Facts
      rows={[
        [t("command"), <span key="c" className="font-mono text-sm break-all">{["make", held.goal, ...held.params].join(" ")}</span>],
        ...(held.chain
          ? ([
              [
                t("chain"),
                <Link key="ch" href={`/training/${held.chain.id}`} className="text-kumo-link hover:underline">
                  {t("ofChain", { chain: held.chain.chain, step: held.chain.step + 1, steps: held.chain.steps })}
                </Link>,
              ],
            ] as [string, ReactNode][])
          : []),
        [t("host"), held.host ?? common("empty")],
        [t("commit"), <span key="m" className="font-mono text-sm">{held.commit?.slice(0, kCommitShown) ?? common("empty")}</span>],
        [t("createdBy"), held.createdBy?.name ?? common("empty")],
        [t("created"), stamp(held.createdAt)],
        [t("started"), stamp(held.startedAt)],
        [t("ran"), ranFor(held, now) ?? common("empty")],
        [t("exitCode"), held.exitCode ?? common("empty")],
        ...(held.reason && held.status !== "DONE" ? ([[t("reason"), t(`reason_${held.reason}` as never)]] as [string, string][]) : []),
      ]}
    />
  ) : (
    <div className="flex flex-col gap-3">
      {Array.from({ length: kFactRows }, (_, at) => (
        <SkeletonLine key={at} minWidth={30} maxWidth={60} />
      ))}
    </div>
  );

  return children({
    title: held?.goal ?? t("title"),
    crumb: held?.goal,
    meta: held ? <JobStatePill status={held.status} /> : undefined,
    actions: held ? (
      held.status === "WAITING" || held.status === "QUEUED" || held.status === "RUNNING" ? (
        <Button variant="secondary-destructive" icon={StopIcon} loading={cancel.isPending} onClick={() => cancel.mutate()}>
          {t("cancel")}
        </Button>
      ) : !going && !held.chain ? (
        <Button variant="secondary" icon={ArrowCounterClockwiseIcon} loading={again.isPending} onClick={() => deskOnly.run(() => again.mutate())}>
          {t("again")}
        </Button>
      ) : undefined
    ) : undefined,
    body: (
      <PageLayout
        aside={<AsideCard title={t("factsTitle")}>{facts}</AsideCard>}
        extra={
          held && held.newRuns.length > 0 ? (
            <AsideCard title={t("runsTitle")}>
              <ul className="m-0 flex list-none flex-col gap-1 p-0">
                {held.newRuns.map((one) => (
                  <li key={one} className="font-mono text-sm break-all">
                    {one}
                  </li>
                ))}
              </ul>
            </AsideCard>
          ) : null
        }
      >
        <div className="flex flex-col gap-6">
          <LayerCard>
            <LayerCard.Secondary className="justify-between">
              <span>{t("logTitle")}</span>
            </LayerCard.Secondary>
            <LayerCard.Primary className="flex flex-col gap-3">
              {held ? <JobProgress job={held} /> : null}
              {held ? <LogStream jobId={held.id} going={going} /> : <SkeletonLine minWidth={40} maxWidth={80} />}
            </LayerCard.Primary>
          </LayerCard>
          {held ? <JobMetrics jobId={held.id} going={going} /> : null}
          {deskOnly.sheet}
        </div>
      </PageLayout>
    ),
  });
}
