"use client";

import { Button, LayerCard } from "@cloudflare/kumo";
import { ArrowCounterClockwiseIcon, StopIcon } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useState, type ReactNode } from "react";

import { LogStream } from "@/components/jobs/log-stream";
import { JobProgress, JobStatePill, stillGoing, useRanFor, type Job } from "@/components/jobs/progress";
import { useCrumb } from "@/components/nav/breadcrumb";
import { Failed } from "@/components/ui/failed";
import { useNotify } from "@/components/ui/notify";
import { AsideCard, Facts, PageHeader, PageLayout } from "@/components/ui/page";
import { SkeletonLine } from "@/components/ui/skeleton";
import { Link, useRouter } from "@/i18n/navigation";
import { api } from "@/lib/api";

const kReadMs = 2_000;
const kFactRows = 8;
const kCommitShown = 12;

/** One job: its log as it is written, its command, machine and outcome on the right (KEHOACH 10.9, 10.12). */
export default function JobPage() {
  const t = useTranslations("jobs");
  const common = useTranslations("common");
  const format = useFormatter();
  const ranFor = useRanFor();
  const router = useRouter();
  const notify = useNotify();
  const cache = useQueryClient();
  const { id } = useParams<{ id: string }>();
  const [now, setNow] = useState(() => Date.now());
  const job = useQuery({
    queryKey: ["jobs", id],
    queryFn: () => api<Job>(`/jobs/${id}`),
    refetchInterval: (query) => (query.state.data && stillGoing(query.state.data) ? kReadMs : false),
  });
  const held = job.data;
  useCrumb(held?.goal);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const cancel = useMutation({
    mutationFn: () => api<Job>(`/jobs/${id}/cancel`, { method: "POST" }),
    onSuccess: (next) => {
      cache.setQueryData(["jobs", id], next);
      notify.done(next.status === "CANCELLED" ? t("cancelled") : t("cancelling"));
    },
    onError: notify.failed,
  });
  const again = useMutation({
    mutationFn: () => api<Job>("/jobs", { method: "POST", json: { goal: held?.goal, params: held?.params ?? [] } }),
    onSuccess: (next) => {
      notify.done(t("queued", { goal: next.goal }));
      router.push(`/jobs/${next.id}`);
    },
    onError: notify.failed,
  });

  if (job.isError) {
    return (
      <>
        <PageHeader title={t("title")} />
        <Failed onRetry={() => void job.refetch()} />
      </>
    );
  }

  const stamp = (at: string | null) => (at ? format.dateTime(new Date(at), { dateStyle: "short", timeStyle: "medium" }) : common("empty"));
  const going = held ? stillGoing(held) : false;
  return (
    <>
      <PageHeader
        title={held?.goal ?? t("title")}
        meta={held ? <JobStatePill status={held.status} /> : undefined}
        actions={
          held ? (
            held.status === "WAITING" || held.status === "QUEUED" || held.status === "RUNNING" ? (
              <Button variant="secondary-destructive" icon={StopIcon} loading={cancel.isPending} onClick={() => cancel.mutate()}>
                {t("cancel")}
              </Button>
            ) : !going && !held.chain ? (
              <Button variant="secondary" icon={ArrowCounterClockwiseIcon} loading={again.isPending} onClick={() => again.mutate()}>
                {t("again")}
              </Button>
            ) : undefined
          ) : undefined
        }
      />
      <PageLayout
        aside={
          <AsideCard title={t("factsTitle")}>
            {held ? (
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
            )}
          </AsideCard>
        }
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
        <LayerCard>
          <LayerCard.Secondary className="justify-between">
            <span>{t("logTitle")}</span>
          </LayerCard.Secondary>
          <LayerCard.Primary className="flex flex-col gap-3">
            {held ? <JobProgress job={held} /> : null}
            {held ? <LogStream jobId={held.id} going={going} /> : <SkeletonLine minWidth={40} maxWidth={80} />}
          </LayerCard.Primary>
        </LayerCard>
      </PageLayout>
    </>
  );
}
