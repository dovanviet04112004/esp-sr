"use client";

import { Banner, Button, LayerCard, LayerDialog, Switch } from "@cloudflare/kumo";
import { DownloadSimpleIcon, HammerIcon, PlusIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";

import {
  BuildPill,
  DATASET_KEYS,
  DATASET_ROLES,
  DatasetStatePill,
  useLength,
  type DatasetBuild,
  type DatasetDetail,
  type DatasetItem,
  type DatasetUse,
} from "@/components/datasets/shared";
import { Failed } from "@/components/ui/failed";
import { shownInline, useNotify } from "@/components/ui/notify";
import { AsideCard, Facts, PageLayout, type RecordParts } from "@/components/ui/page";
import { SkeletonLine } from "@/components/ui/skeleton";
import { Link, useRouter } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { useFault } from "@/lib/fault";
import type { Page } from "@/lib/socket";

const kItems = 50;
const kFactRows = 6;
const kShaShown = 12;
const PERCENT = 100;
const MS_PER_S = 1000;

/** One frozen dataset wherever it opens: its roles, speakers, recordings and builds in the main column, the record and its
 *  actions on the right (KEHOACH 10.9, 10.12). */
export function DatasetRecord({ id, children }: { id: string; children: (parts: RecordParts) => ReactNode }) {
  const t = useTranslations("datasets");
  const format = useFormatter();
  const length = useLength();
  const day = (value: string) => format.dateTime(new Date(`${value}T00:00:00`), { dateStyle: "short" });
  const router = useRouter();
  const notify = useNotify();
  const [building, setBuilding] = useState(false);
  const dataset = useQuery({
    queryKey: DATASET_KEYS.one(id),
    queryFn: () => api<DatasetDetail>(`/datasets/${id}`),
  });
  const held = dataset.data;

  const download = useMutation({
    mutationFn: () => api<unknown>(`/datasets/${id}/manifest`),
    onSuccess: (manifest) => {
      const link = document.createElement("a");
      link.href = URL.createObjectURL(
        new Blob([`${JSON.stringify(manifest, null, 1)}\n`], {
          type: "application/json",
        }),
      );
      link.download = `${held?.folder ?? id}.json`;
      link.click();
      URL.revokeObjectURL(link.href);
    },
    onError: notify.failed,
  });

  if (dataset.isError) {
    return children({ title: t("title"), onRetry: () => void dataset.refetch(), error: dataset.error, body: null });
  }

  const withdrawn = held?.withdrawnAt != null;
  const rule = held?.rule;
  const body = (
    <PageLayout
      aside={
        <AsideCard title={t("factsTitle")}>
          {held && rule ? (
            <Facts
              rows={[
                [
                  t("folder"),
                  <span key="f" className="font-mono">
                    {held.folder}
                  </span>,
                ],
                [t("length"), length(held.seconds)],
                [
                  t("shares"),
                  t("sharesValue", {
                    val: Math.round(held.valShare * PERCENT),
                    test: Math.round(held.testShare * PERCENT),
                  }),
                ],
                [t("kinds"), rule.kinds.length ? rule.kinds.map((one) => t(`kind_${one}`)).join(", ") : t("all")],
                ...(rule.sources.length ? [[t("sources"), rule.sources.map((one) => t(`source_${one}`)).join(", ")] as [string, string]] : []),
                [t("phrases"), rule.phrases.length ? rule.phrases.map((one) => one.text).join(", ") : t("all")],
                [t("speakersPick"), rule.speakers.length ? rule.speakers.map((one) => one.code).join(", ") : t("all")],
                [t("days"), rule.from || rule.to ? `${rule.from ? day(rule.from) : "…"} – ${rule.to ? day(rule.to) : "…"}` : t("all")],
                [
                  t("manifest"),
                  <span key="m" className="font-mono" title={held.manifestSha256}>
                    {held.manifestSha256.slice(0, kShaShown)}
                  </span>,
                ],
                [t("created"), `${format.dateTime(new Date(held.createdAt), "medium")}${held.createdBy ? ` · ${held.createdBy.name}` : ""}`],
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
        held ? (
          <AsideCard title={t("actionsTitle")}>
            <div className="flex flex-col gap-2">
              <Button
                variant="secondary"
                icon={PlusIcon}
                className="w-full justify-start"
                onClick={() => router.push(`/datasets/new?from=${held.id}`)}
              >
                {t("newVersion")}
              </Button>
              <Button
                variant="secondary"
                icon={DownloadSimpleIcon}
                className="w-full justify-start"
                loading={download.isPending}
                onClick={() => download.mutate()}
              >
                {t("manifestDownload")}
              </Button>
            </div>
          </AsideCard>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-6">
        {held && withdrawn ? (
          <Banner
            variant="error"
            icon={<WarningCircleIcon weight="fill" />}
            title={t("withdrawnTitle", {
              code: held.withdrawnSpeaker ?? "",
            })}
            description={t("withdrawnBody", {
              folder: held.folder,
              count: held.machines.length,
              machines: held.machines.join(", "),
            })}
          />
        ) : null}
        <LayerCard>
          <LayerCard.Secondary>{t("rolesTitle")}</LayerCard.Secondary>
          <LayerCard.Primary className="p-0">
            {!held ? (
              <div className="p-4">
                <SkeletonLine minWidth={40} maxWidth={80} />
              </div>
            ) : (
              <ul className="m-0 flex list-none flex-col p-0">
                {DATASET_ROLES.map((role) => {
                  const one = held.roles.find((row) => row.role === role);
                  const people = held.speakerRoles.filter((row) => row.role === role);
                  return (
                    <li
                      key={role}
                      className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-kumo-hairline px-4 py-3 last:border-0"
                    >
                      <span className="flex min-w-0 grow basis-64 flex-col gap-1">
                        <span className="font-medium">{t(`role_${role}`)}</span>
                        <span className="flex flex-wrap gap-x-3 gap-y-1 text-sm">
                          {people.length === 0 ? (
                            <span className="text-kumo-subtle">{t("roleNobody")}</span>
                          ) : (
                            people.map((person) =>
                              person.speakerId ? (
                                <Link key={person.code} href={`/speakers/${person.speakerId}`} className="font-mono text-kumo-link hover:underline">
                                  {person.code}
                                </Link>
                              ) : (
                                <span key={person.code} className="font-mono">
                                  {person.code}
                                </span>
                              ),
                            )
                          )}
                        </span>
                      </span>
                      <span className="text-sm text-kumo-subtle tabular-nums">
                        {one
                          ? t("roleLine", {
                              items: one.items,
                              speakers: one.speakers,
                              length: length(one.seconds),
                            })
                          : null}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </LayerCard.Primary>
        </LayerCard>
        {held ? <Uses dataset={held} /> : null}
        <Builds builds={held?.builds} />
        <Items id={id} />
      </div>
    </PageLayout>
  );
  return (
    <>
      {children({
        title: held ? held.folder : t("title"),
        description: held?.note ?? undefined,
        crumb: held?.folder,
        meta: held ? <DatasetStatePill withdrawn={withdrawn} /> : undefined,
        actions:
          held && !withdrawn ? (
            <Button variant="primary" icon={HammerIcon} onClick={() => setBuilding(true)}>
              {t("build")}
            </Button>
          ) : undefined,
        body,
      })}
      {building && held ? <Build dataset={held} onClose={() => setBuilding(false)} /> : null}
    </>
  );
}

/** The dataset's "Dùng để học" flags: the command model and each wake word it holds, with what each gets from it
 *  (KEHOACH 10.9). */
function Uses({ dataset }: { dataset: DatasetDetail }) {
  const t = useTranslations("datasets");
  const format = useFormatter();
  const notify = useNotify();
  const client = useQueryClient();
  const withdrawn = dataset.withdrawnAt != null;
  const nameOf = (one: DatasetUse) => (one.target === "COMMAND" ? t("useCommand") : t("useWake", { wake: one.wake ?? "" }));
  const set = useMutation({
    mutationFn: (turned: DatasetUse) => {
      const next = dataset.uses.map((one) => (one === turned ? { ...one, on: !one.on } : one));
      return api<DatasetDetail>(`/datasets/${dataset.id}/uses`, {
        method: "PUT",
        json: {
          command: next.some((one) => one.target === "COMMAND" && one.on),
          wakeIds: next.flatMap((one) => (one.target === "WAKE" && one.on && one.wakeId ? [one.wakeId] : [])),
        },
      });
    },
    onSuccess: (saved, turned) => {
      client.setQueryData(DATASET_KEYS.one(dataset.id), saved);
      notify.done(t(turned.on ? "useTurnedOff" : "useTurnedOn", { what: nameOf(turned) }));
    },
    onError: notify.failed,
  });
  return (
    <LayerCard>
      <LayerCard.Secondary>{t("usesTitle")}</LayerCard.Secondary>
      <LayerCard.Primary className="flex flex-col gap-1">
        <p className="m-0 text-sm text-pretty text-kumo-subtle">{withdrawn ? t("usesWithdrawn") : t("usesLead")}</p>
        <ul className="m-0 flex list-none flex-col p-0">
          {dataset.uses.map((one) => (
            <li key={`${one.target}:${one.wakeId ?? ""}`} className="flex flex-col gap-1 border-b border-kumo-hairline py-3 last:border-0">
              <Switch
                label={nameOf(one)}
                checked={one.on}
                disabled={set.isPending || (withdrawn && !one.on)}
                onCheckedChange={() => set.mutate(one)}
              />
              <span className="text-sm text-kumo-subtle tabular-nums">
                {one.target === "COMMAND"
                  ? t("useCommandGives", { items: one.items, said: one.said })
                  : t("useWakeGives", { said: one.said, near: one.near, other: one.items - one.said - one.near })}
              </span>
              {one.on && one.by && one.at ? (
                <span className="text-sm text-kumo-subtle">{t("useOnBy", { name: one.by.name, at: format.dateTime(new Date(one.at), "medium") })}</span>
              ) : null}
              {one.roomSeen ? (
                <span className="text-sm text-pretty text-kumo-danger">{t(one.on ? "useRoomSeenOn" : "useRoomSeenOff", { boards: one.testBoards.join(", ") })}</span>
              ) : null}
            </li>
          ))}
        </ul>
      </LayerCard.Primary>
    </LayerCard>
  );
}

function Builds({ builds }: { builds: DatasetBuild[] | undefined }) {
  const t = useTranslations("datasets");
  const format = useFormatter();
  return (
    <LayerCard>
      <LayerCard.Secondary>{t("buildsTitle")}</LayerCard.Secondary>
      <LayerCard.Primary className="p-0">
        {!builds ? (
          <div className="p-4">
            <SkeletonLine minWidth={40} maxWidth={80} />
          </div>
        ) : builds.length === 0 ? (
          <p className="m-0 p-4 text-kumo-subtle">{t("buildsNone")}</p>
        ) : (
          <ul className="m-0 flex list-none flex-col p-0">
            {builds.map((one) => (
              <li key={one.jobId} className="border-b border-kumo-hairline last:border-0">
                <Link href={`/jobs/${one.jobId}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 hover:bg-kumo-tint">
                  <BuildPill status={one.status} />
                  <span className="text-sm">{one.host ?? t("noMachine")}</span>
                  {one.reason ? <span className="font-mono text-sm text-kumo-subtle">{one.reason}</span> : null}
                  <span className="ms-auto text-sm text-kumo-subtle tabular-nums">
                    {format.dateTime(new Date(one.createdAt), {
                      dateStyle: "short",
                      timeStyle: "short",
                    })}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </LayerCard.Primary>
    </LayerCard>
  );
}

function Items({ id }: { id: string }) {
  const t = useTranslations("datasets");
  const common = useTranslations("common");
  const length = useLength();
  const items = useInfiniteQuery({
    queryKey: DATASET_KEYS.items(id, ""),
    initialPageParam: 0,
    queryFn: ({ pageParam }) => api<Page<DatasetItem>>(`/datasets/${id}/items?skip=${pageParam}&take=${kItems}`),
    getNextPageParam: (last, pages) => {
      const shown = pages.reduce((sum, one) => sum + one.rows.length, 0);
      return shown < last.total ? shown : undefined;
    },
  });
  const rows = items.data?.pages.flatMap((page) => page.rows) ?? [];
  const total = items.data?.pages[0]?.total ?? 0;
  return (
    <LayerCard>
      <LayerCard.Secondary>{t("itemsTitle")}</LayerCard.Secondary>
      <LayerCard.Primary className="p-0">
        {items.isPending ? (
          <div className="p-4">
            <SkeletonLine minWidth={40} maxWidth={80} />
          </div>
        ) : items.isError ? (
          <Failed onRetry={() => void items.refetch()} />
        ) : (
          <>
            <ul className="m-0 flex list-none flex-col p-0">
              {rows.map((one) => (
                <li key={one.id} className="flex flex-col gap-0.5 border-b border-kumo-hairline px-4 py-2.5 last:border-0">
                  <span className="text-pretty">{one.text}</span>
                  <span className="text-sm text-kumo-subtle">
                    {[
                      one.speaker,
                      t(`role_${one.role}`),
                      t(`textSource_${one.textSource}`),
                      t("timed", {
                        count: one.timedWords,
                      }),
                      length(one.durationMs / MS_PER_S),
                    ].join(" · ")}
                  </span>
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-kumo-hairline px-4 py-2 text-sm text-kumo-subtle">
              <span className="tabular-nums">
                {common("showingOf", {
                  shown: rows.length,
                  total,
                })}
              </span>
              {items.hasNextPage ? (
                <Button variant="ghost" size="sm" loading={items.isFetchingNextPage} onClick={() => void items.fetchNextPage()}>
                  {common("loadMore")}
                </Button>
              ) : null}
            </div>
          </>
        )}
      </LayerCard.Primary>
    </LayerCard>
  );
}

/** Ask a worker to copy the dataset to raw/app/ and cut its split; the job's own page follows it. */
function Build({ dataset, onClose }: { dataset: DatasetDetail; onClose: () => void }) {
  const t = useTranslations("datasets");
  const common = useTranslations("common");
  const cache = useQueryClient();
  const notify = useNotify();
  const faultOf = useFault();
  const build = useMutation({
    mutationFn: () =>
      api<DatasetBuild>(`/datasets/${dataset.id}/build`, {
        method: "POST",
      }),
    onSuccess: () => {
      notify.done(t("queued"));
      void cache.invalidateQueries({ queryKey: DATASET_KEYS.all });
      onClose();
    },
    onError: shownInline,
  });
  return (
    <LayerDialog.Root open onOpenChange={(open) => (open ? null : onClose())} dismissDisabled={build.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("buildTitle", { folder: dataset.folder })}</LayerDialog.Title>
        <LayerDialog.Description>{t("buildAsk", { folder: dataset.folder })}</LayerDialog.Description>
        <LayerDialog.Body>
          {build.isError ? (
            <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(build.error)} />
          ) : (
            <p className="m-0 text-sm text-kumo-subtle">{t("buildNote")}</p>
          )}
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary loading={build.isPending} onClick={() => build.mutate()}>
            {t("build")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}
