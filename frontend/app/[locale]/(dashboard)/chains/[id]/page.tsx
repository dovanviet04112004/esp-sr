"use client";

import { Button, Input, LayerCard } from "@cloudflare/kumo";
import { ArrowCounterClockwiseIcon, StopIcon } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";

import { LogStream } from "@/components/jobs/log-stream";
import {
    JobStatePill,
    stillGoing,
    useRanFor,
    type ChainDetail,
    type ChainStep,
} from "@/components/jobs/progress";
import { useCrumb } from "@/components/nav/breadcrumb";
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

/** The step whose log the page opens on: the one running, else the last one that ran. */
function stepShown(steps: ChainStep[]): ChainStep | undefined {
    return (
        steps.find(
            (one) => one.status === "RUNNING" || one.status === "CANCELLING",
        ) ??
        steps.filter((one) => one.startedAt).at(-1) ??
        steps[0]
    );
}

/** The values the first waiting step needs, given in place; they go to every step not yet run. */
function GiveValues({ chainId, step }: { chainId: string; step: ChainStep }) {
    const t = useTranslations("chains");
    const notify = useNotify();
    const cache = useQueryClient();
    const [values, setValues] = useState<Record<string, string>>({});
    const filled = step.needs.every(
        (name) => (values[name] ?? "").trim() !== "",
    );
    const give = useMutation({
        mutationFn: () =>
            api<ChainDetail>(`/chains/${chainId}/values`, {
                method: "POST",
                json: {
                    params: step.needs.map(
                        (name) => `${name}=${(values[name] ?? "").trim()}`,
                    ),
                },
            }),
        onSuccess: (next) => {
            cache.setQueryData(["chains", chainId], next);
            notify.done(t("given"));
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
        <form onSubmit={submit} className="flex flex-col gap-1 pe-4 pb-3 ps-12">
            <div className="flex flex-wrap items-center gap-2">
                {step.needs.map((name) => (
                    <Input
                        key={name}
                        aria-label={t("valueLabel", { name })}
                        placeholder={name}
                        className="w-40 font-mono"
                        value={values[name] ?? ""}
                        onChange={(event) =>
                            setValues((held) => ({
                                ...held,
                                [name]: event.target.value,
                            }))
                        }
                    />
                ))}
                <Button
                    type="submit"
                    variant="primary"
                    loading={give.isPending}
                    disabled={!filled}
                >
                    {t("giveSubmit")}
                </Button>
            </div>
            {step.needs.includes("ROW") ? (
                <span className="text-sm text-kumo-subtle">{t("rowHint")}</span>
            ) : null}
        </form>
    );
}

/** One chain: its steps in order with the log of the one picked, its machine and run on the right (KEHOACH 10.9, 10.12). */
export default function ChainPage() {
    const t = useTranslations("chains");
    const jobs = useTranslations("jobs");
    const common = useTranslations("common");
    const format = useFormatter();
    const ranFor = useRanFor();
    const router = useRouter();
    const notify = useNotify();
    const cache = useQueryClient();
    const { id } = useParams<{ id: string }>();
    const [now, setNow] = useState(() => Date.now());
    const [picked, setPicked] = useState<string | null>(null);
    const chain = useQuery({
        queryKey: ["chains", id],
        queryFn: () => api<ChainDetail>(`/chains/${id}`),
        refetchInterval: (query) =>
            query.state.data && stillGoing(query.state.data) ? kReadMs : false,
    });
    const held = chain.data;
    useCrumb(held?.chain);

    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, []);

    const cancel = useMutation({
        mutationFn: () =>
            api<ChainDetail>(`/chains/${id}/cancel`, { method: "POST" }),
        onSuccess: (next) => {
            cache.setQueryData(["chains", id], next);
            notify.done(
                next.status === "CANCELLED" ? t("cancelled") : t("cancelling"),
            );
        },
        onError: notify.failed,
    });
    const retry = useMutation({
        mutationFn: () =>
            api<ChainDetail>(`/chains/${id}/retry`, { method: "POST" }),
        onSuccess: (next) => {
            notify.done(
                t("retried", { goal: next.stepRows[0]?.goal ?? next.chain }),
            );
            router.push(`/chains/${next.id}`);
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

    const stamp = (at: string | null) =>
        at
            ? format.dateTime(new Date(at), {
                  dateStyle: "short",
                  timeStyle: "medium",
              })
            : common("empty");
    const steps = held?.stepRows ?? [];
    const shown = steps.find((one) => one.id === picked) ?? stepShown(steps);
    const waiting = steps.find((one) => one.status === "WAITING");
    const firstWaiting =
        held?.status === "WAITING" ||
        held?.status === "QUEUED" ||
        held?.status === "RUNNING"
            ? waiting
            : undefined;
    return (
        <>
            <PageHeader
                title={held?.chain ?? t("title")}
                meta={held ? <JobStatePill status={held.status} /> : undefined}
                actions={
                    held ? (
                        held.status === "WAITING" ||
                        held.status === "QUEUED" ||
                        held.status === "RUNNING" ? (
                            <Button
                                variant="secondary-destructive"
                                icon={StopIcon}
                                loading={cancel.isPending}
                                onClick={() => cancel.mutate()}
                            >
                                {t("cancel")}
                            </Button>
                        ) : held.status === "FAILED" ||
                          held.status === "CANCELLED" ? (
                            <Button
                                variant="secondary"
                                icon={ArrowCounterClockwiseIcon}
                                loading={retry.isPending}
                                onClick={() => retry.mutate()}
                            >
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
                                    [jobs("host"), held.host ?? t("hostNone")],
                                    [
                                        t("runLabel"),
                                        <span
                                            key="r"
                                            className="font-mono text-sm break-all"
                                        >
                                            {held.run ?? t("runNone")}
                                        </span>,
                                    ],
                                    [
                                        jobs("params"),
                                        <span
                                            key="p"
                                            className="font-mono text-sm break-all"
                                        >
                                            {held.params.length > 0
                                                ? held.params.join(" ")
                                                : t("paramsNone")}
                                        </span>,
                                    ],
                                    [
                                        jobs("createdBy"),
                                        held.createdBy?.name ?? common("empty"),
                                    ],
                                    [jobs("created"), stamp(held.createdAt)],
                                    [jobs("started"), stamp(held.startedAt)],
                                    [
                                        jobs("ran"),
                                        ranFor(held, now) ?? common("empty"),
                                    ],
                                    ...(held.retryOfId
                                        ? ([
                                              [
                                                  t("retryOf"),
                                                  <Link
                                                      key="o"
                                                      href={`/chains/${held.retryOfId}`}
                                                      className="text-kumo-link hover:underline"
                                                  >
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
                                    <SkeletonLine
                                        key={at}
                                        minWidth={30}
                                        maxWidth={60}
                                    />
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
                                ? steps.map((step) => (
                                      <div
                                          key={step.id}
                                          className="border-b border-kumo-hairline last:border-0"
                                      >
                                          <button
                                              type="button"
                                              onClick={() => setPicked(step.id)}
                                              aria-pressed={
                                                  shown?.id === step.id
                                              }
                                              className={cn(
                                                  "flex min-h-11 w-full items-center gap-3 px-4 py-2 text-start hover:bg-kumo-tint",
                                                  shown?.id === step.id &&
                                                      "bg-kumo-tint",
                                              )}
                                          >
                                              <span className="w-5 shrink-0 text-end text-kumo-subtle tabular-nums">
                                                  {step.step + 1}
                                              </span>
                                              <span className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                                                  <span className="truncate font-mono text-sm">
                                                      {step.goal}
                                                  </span>
                                                  {step.gpu ? (
                                                      <StatePill tone="idle">
                                                          {t("stepGpu")}
                                                      </StatePill>
                                                  ) : null}
                                                  {step.makesRun ||
                                                  step.takesRun ? (
                                                      <span className="text-sm text-kumo-subtle">
                                                          {t(
                                                              step.makesRun
                                                                  ? "makesRun"
                                                                  : "takesRun",
                                                          )}
                                                      </span>
                                                  ) : null}
                                                  {step.reason &&
                                                  step.status !== "DONE" ? (
                                                      <span className="text-sm text-kumo-subtle">
                                                          {jobs(
                                                              `reason_${step.reason}` as never,
                                                          )}
                                                      </span>
                                                  ) : null}
                                              </span>
                                              <span className="shrink-0 text-sm text-kumo-subtle tabular-nums">
                                                  {ranFor(step, now) ?? ""}
                                              </span>
                                              <JobStatePill
                                                  status={step.status}
                                              />
                                          </button>
                                          {firstWaiting?.id === step.id ? (
                                              <GiveValues
                                                  chainId={held.id}
                                                  step={step}
                                              />
                                          ) : null}
                                      </div>
                                  ))
                                : Array.from({ length: kStepRows }, (_, at) => (
                                      <div key={at} className="px-4 py-3">
                                          <SkeletonLine
                                              minWidth={40}
                                              maxWidth={70}
                                          />
                                      </div>
                                  ))}
                        </LayerCard.Primary>
                    </LayerCard>
                    {held && shown ? (
                        <LayerCard>
                            <LayerCard.Secondary className="justify-between">
                                <span>
                                    {t("logTitle", { goal: shown.goal })}
                                </span>
                                <Link
                                    href={`/jobs/${shown.id}`}
                                    className="text-sm text-kumo-link hover:underline"
                                >
                                    {t("openJob")}
                                </Link>
                            </LayerCard.Secondary>
                            <LayerCard.Primary>
                                {shown.startedAt ? (
                                    <LogStream
                                        key={shown.id}
                                        jobId={shown.id}
                                        going={stillGoing(shown)}
                                    />
                                ) : (
                                    <p className="m-0 text-kumo-subtle">
                                        {t("logNone")}
                                    </p>
                                )}
                            </LayerCard.Primary>
                        </LayerCard>
                    ) : null}
                </div>
            </PageLayout>
        </>
    );
}
