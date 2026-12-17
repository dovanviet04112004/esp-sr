"use client";

import { Button, LayerCard } from "@cloudflare/kumo";
import { SwapIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useParams } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";

import { useActionWords } from "@/components/activities/shared";
import { BoxedPicture } from "@/components/captures/box-overlay";
import { NoteBlock, NotePlayer } from "@/components/captures/capture-viewer";
import { CapturePills, type CaptureDetail } from "@/components/captures/shared";
import { PickActivity } from "@/components/journal/assign-activity";
import { ActionLine, EntryPill } from "@/components/journal/entry-card";
import type { Entry } from "@/components/journal/shared";
import { useCrumb } from "@/components/nav/breadcrumb";
import { PlayerBar } from "@/components/recording/player";
import { Failed, isGone } from "@/components/ui/failed";
import { AsideCard, Facts, PageHeader, PageLayout } from "@/components/ui/page";
import { SkeletonLine } from "@/components/ui/skeleton";
import { Link } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { ENTRY_KEYS } from "@/lib/socket";

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <LayerCard>
      <LayerCard.Secondary>{title}</LayerCard.Secondary>
      <LayerCard.Primary className="flex flex-col gap-4">{children}</LayerCard.Primary>
    </LayerCard>
  );
}

/** The tries of one picture in the order they were taken, each opening its own page. */
function Tries({ captures }: { captures: CaptureDetail[] }) {
  const format = useFormatter();
  return (
    <ul className="m-0 grid list-none grid-cols-2 gap-3 p-0 sm:grid-cols-3 lg:grid-cols-4">
      {captures.map((capture) => (
        <li key={capture.id} className="min-w-0">
          <Link href={`/captures/${capture.id}`} className="flex h-full flex-col gap-1.5 rounded-lg p-1 hover:bg-kumo-tint focus-visible:outline-2 focus-visible:outline-kumo-focus">
            <BoxedPicture capture={capture} />
            <span className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 px-0.5 text-sm">
              <span className="tabular-nums">{format.dateTime(new Date(capture.listedAt), { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</span>
              <CapturePills row={capture} />
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function Note({ capture }: { capture: CaptureDetail }) {
  const t = useTranslations("captures");
  return (
    <NotePlayer capture={capture}>
      {capture.noteLink ? <PlayerBar label={t("noteListen")} /> : null}
      <NoteBlock capture={capture} />
    </NotePlayer>
  );
}

/** One piece of work: every action with what answered it, tries that fell short included, and its notes to hear and read;
 *  the work itself can be put right when the board misheard it (KEHOACH 10.17). */
export default function EntryPage() {
  const t = useTranslations("journal");
  const common = useTranslations("common");
  const format = useFormatter();
  const words = useActionWords();
  const { id } = useParams<{ id: string }>();
  const [correcting, setCorrecting] = useState(false);
  const read = useQuery({ queryKey: ENTRY_KEYS.one(id), queryFn: () => api<Entry>(`/journal/${id}`) });
  const entry = read.data;
  useCrumb(entry?.name ?? (isGone(read.error) ? common("goneTitle") : undefined));
  if (read.isError) {
    return (
      <>
        <PageHeader title={t("title")} />
        <Failed onRetry={() => void read.refetch()} error={read.error} back={{ href: "/journal", label: t("title") }} />
      </>
    );
  }
  const started = entry ? format.dateTime(new Date(entry.startedAt), { dateStyle: "medium", timeStyle: "short" }) : undefined;
  const placed = new Set<string>();
  const answering = (at: number, kind: "PHOTO" | "NOTE") =>
    (entry?.captures ?? []).filter((one) => {
      const fits = one.entry?.step === at || (entry?.corrected === true && kind === "NOTE" && one.noteMs > 0);
      if (fits) {
        placed.add(one.id);
      }
      return fits;
    });
  const parts = entry?.actions.map((action, at) => ({ action, at, captures: answering(at, action.kind) })) ?? [];
  const others = (entry?.captures ?? []).filter((one) => !placed.has(one.id));

  return (
    <>
      <PageHeader
        title={entry?.name ?? t("title")}
        description={started}
        meta={entry ? <EntryPill entry={entry} /> : undefined}
        actions={
          entry ? (
            <Button variant="secondary" icon={SwapIcon} onClick={() => setCorrecting(true)}>
              {t("correct")}
            </Button>
          ) : undefined
        }
      />
      <PageLayout
        aside={
          <AsideCard title={t("factsTitle")}>
            {entry ? (
              <div className="flex flex-col gap-4">
                <Facts
                  rows={[
                    [t("factStarted"), started],
                    [
                      t("filterBoard"),
                      <Link key="board" href={`/devices/${entry.device.deviceId}`} className="text-kumo-link hover:underline">
                        {entry.device.name ?? entry.device.deviceId}
                      </Link>,
                    ],
                    [t("factHow"), t(entry.corrected ? "howPerson" : "howBoard")],
                    [t("filterState"), t(`state_${entry.state}`)],
                  ]}
                />
                <div className="flex flex-col gap-1.5">
                  {entry.actions.map((action, at) => (
                    <ActionLine key={at} action={action} />
                  ))}
                </div>
              </div>
            ) : (
              <SkeletonLine minWidth={30} maxWidth={60} />
            )}
          </AsideCard>
        }
      >
        <div className="flex flex-col gap-6">
          {parts.map(({ action, at, captures }) => (
            <Part key={at} title={`${at + 1}. ${words(action)}`}>
              {captures.length === 0 ? (
                <p className="m-0 text-kumo-subtle">{t(action.kind === "PHOTO" ? "photoMissing" : "noteMissing")}</p>
              ) : action.kind === "PHOTO" ? (
                <Tries captures={captures} />
              ) : (
                captures.map((capture) => <Note key={capture.id} capture={capture} />)
              )}
            </Part>
          ))}
          {others.length > 0 ? (
            <Part title={t("others")}>
              <Tries captures={others} />
            </Part>
          ) : null}
          {entry ? null : <SkeletonLine minWidth={40} maxWidth={90} />}
        </div>
      </PageLayout>
      {correcting && entry ? (
        <PickActivity
          title={t("correctTitle")}
          lead={t("correctLead", { name: entry.name })}
          action={t("correct")}
          seen={[...new Set(entry.captures.flatMap((one) => one.boxes.map((box) => box.name)))]}
          current={entry.activityId}
          send={async (activityId) => {
            const right = await api<Entry>(`/journal/${entry.id}`, { method: "PATCH", json: { activityId } });
            return t("corrected", { name: right.name });
          }}
          onClose={() => setCorrecting(false)}
        />
      ) : null}
    </>
  );
}
