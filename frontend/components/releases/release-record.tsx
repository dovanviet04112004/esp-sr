"use client";

import { LayerCard } from "@cloudflare/kumo";
import { useQuery } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { CHIP_NAME } from "@/components/devices/shared";
import { OfferAllButton, useReleaseBoards } from "@/components/releases/rollout";
import { RELEASE_KEYS, ReleaseSource, ReleaseTarget, shortCommit, useBytes, type ModelEntry, type Release } from "@/components/releases/shared";
import { AsideCard, Facts, PageLayout, type RecordParts } from "@/components/ui/page";
import { StatePill } from "@/components/ui/pill";
import { SkeletonLine } from "@/components/ui/skeleton";
import { api } from "@/lib/api";
import { useSession } from "@/lib/auth";

const kFactRows = 11;
const PERMILLE = 1000;
const kShaShown = 16;

function Entries({ entries }: { entries: ModelEntry[] }) {
  const t = useTranslations("releases");
  const bytes = useBytes();
  const kindOf = (kind: string) => (t.has(`entry_${kind}` as never) ? t(`entry_${kind}` as never) : kind);
  return (
    <ul className="m-0 flex list-none flex-col p-0">
      {entries.map((entry, at) => (
        <li key={`${entry.name}-${at}`} className="flex items-start justify-between gap-4 border-b border-kumo-hairline py-2.5 last:border-0">
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="truncate font-mono text-sm font-medium">{entry.name}</span>
            <span className="text-sm text-kumo-subtle">{[kindOf(entry.kind), entry.inFlash ? t("inFlash") : null].filter(Boolean).join(" · ")}</span>
            <span className="truncate font-mono text-xs text-kumo-subtle" title={entry.sha256}>{`${entry.sha256.slice(0, kShaShown)}…`}</span>
          </span>
          <span className="shrink-0 tabular-nums">{bytes(entry.sizeBytes)}</span>
        </li>
      ))}
    </ul>
  );
}

/** One release wherever it opens: what its file holds in the main column; its facts, where it came from and how its chip
 *  was checked on the right (KEHOACH 10.10, 10.12). */
export function ReleaseRecord({ id, children }: { id: string; children: (parts: RecordParts) => ReactNode }) {
  const t = useTranslations("releases");
  const common = useTranslations("common");
  const format = useFormatter();
  // ESP-IDF stamps the image with the compiler's English __DATE__ and __TIME__; one it cannot read stays as written.
  const builtAtShown = (raw: string) => {
    const at = new Date(raw.replace(/\s+/g, " "));
    return Number.isNaN(at.getTime()) ? raw : format.dateTime(at, { dateStyle: "medium", timeStyle: "medium" });
  };
  const bytes = useBytes();
  const release = useQuery({ queryKey: [...RELEASE_KEYS.one, id], queryFn: () => api<Release>(`/releases/${id}`) });
  const held = release.data;
  const boards = useReleaseBoards(id);
  const { user } = useSession();

  if (release.isError) {
    return children({ title: t("title"), onRetry: () => void release.refetch(), error: release.error, body: null });
  }

  const firmware = held?.contents.firmware;
  const models = held?.contents.models;
  const vision = held?.contents.vision;
  return children({
    title: held?.version ?? t("title"),
    description: held?.note ?? undefined,
    crumb: held?.version,
    actions:
      held && user?.role !== "USER" && boards.data && boards.data.offerable > 0 ? (
        <OfferAllButton releaseId={held.id} version={held.version} count={boards.data.offerable} />
      ) : undefined,
    meta: held ? (
      <>
        <StatePill>{t(`kind_${held.kind}`)}</StatePill>
        <span className="text-kumo-subtle">
          <ReleaseTarget chip={held.chip} board={held.board} />
        </span>
      </>
    ) : undefined,
    body: (
      <PageLayout
        aside={
          <AsideCard title={t("factsTitle")}>
            {held ? (
              <div className="flex flex-col gap-3">
                <Facts
                  rows={[
                    [t("kind"), t(`kind_${held.kind}`)],
                    [t("chip"), CHIP_NAME[held.chip] ?? held.chip],
                    [t("board"), held.board],
                    [t("version"), <span key="v" className="font-mono">{held.version}</span>],
                    [t("size"), bytes(held.sizeBytes)],
                    [t("colRunning"), held.running > 0 ? t("runningBoards", { count: held.running }) : <span key="n" className="text-kumo-subtle">{t("runningNone")}</span>],
                    [t("sha256"), <span key="s" className="font-mono text-sm break-all select-all">{held.sha256}</span>],
                    ...(held.kind !== "FIRMWARE" ? ([[t("minFw"), held.minFwVersion ?? t("minFwNone")]] as [string, string][]) : []),
                    [t("source"), <ReleaseSource key="o" release={held} />],
                    ...(held.run
                      ? ([[t("run"), <span key="r" className="font-mono text-sm break-all" title={held.run}>{held.run.split("/").at(-1)}</span>]] as [string, ReactNode][])
                      : []),
                    held.machine ? [t("machine"), held.machine] : [t("handBy"), held.createdBy?.name ?? t("handGone")],
                    ...(held.commit
                      ? ([[t("commit"), <span key="c" className="font-mono text-sm select-all" title={held.commit}>{shortCommit(held.commit)}</span>]] as [string, ReactNode][])
                      : []),
                    [t("created"), format.dateTime(new Date(held.createdAt), { dateStyle: "short", timeStyle: "medium" })],
                  ]}
                />
                <p className="m-0 text-sm text-pretty text-kumo-subtle">
                  {held.kind === "FIRMWARE"
                    ? t("chipGuardFirmware", { chip: CHIP_NAME[held.chip] ?? held.chip })
                    : held.kind === "VISION"
                      ? t("chipGuardVision")
                      : t("chipGuardModels")}
                </p>
              </div>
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
          <LayerCard.Secondary className="justify-between">
            <span>{t("contentsTitle")}</span>
            {models ? <span className="text-sm font-normal text-kumo-subtle">{t("entryCount", { count: models.entries.length })}</span> : null}
            {vision ? <span className="text-sm font-normal text-kumo-subtle">{t("classCount", { count: vision.classes.length })}</span> : null}
          </LayerCard.Secondary>
          <LayerCard.Primary className="flex flex-col gap-4">
            {!held ? <SkeletonLine minWidth={40} maxWidth={90} /> : null}
            {firmware ? (
              <Facts
                rows={[
                  [t("project"), <span key="p" className="font-mono">{firmware.projectName}</span>],
                  [t("idf"), firmware.idfVersion],
                  [t("builtAt"), builtAtShown(firmware.builtAt)],
                  [t("signature"), <StatePill key="g" tone={firmware.signed ? "good" : "waiting"}>{firmware.signed ? t("signed") : t("unsigned")}</StatePill>],
                ]}
              />
            ) : null}
            {firmware && !firmware.signed ? <p className="m-0 text-sm text-pretty text-kumo-subtle">{t("unsignedHint")}</p> : null}
            {models ? (
              <>
                <Facts
                  rows={[
                    [t("format"), models.formatVer],
                    [t("gridHash"), <span key="h" className="font-mono">{models.gridHash}</span>],
                  ]}
                />
                <Entries entries={models.entries} />
              </>
            ) : null}
            {vision ? (
              <>
                <Facts
                  rows={[
                    [t("visionName"), <span key="n" className="font-mono">{vision.name}</span>],
                    [t("visionInput"), t("visionInputSize", { size: vision.inputSize })],
                    [t("visionScore"), format.number(vision.scorePermille / PERMILLE, { style: "percent" })],
                    [t("visionTopK"), vision.topK],
                  ]}
                />
                <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">
                  {vision.classes.map((name, at) => (
                    <li key={`${name}-${at}`} className="rounded-md bg-kumo-tint px-2 py-0.5 text-sm">
                      {name}
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
            {held && !firmware && !models && !vision ? <p className="m-0 text-kumo-subtle">{common("noData")}</p> : null}
          </LayerCard.Primary>
        </LayerCard>
        </div>
      </PageLayout>
    ),
  });
}
