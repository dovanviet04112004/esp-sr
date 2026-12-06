"use client";

import { Button, LayerCard } from "@cloudflare/kumo";
import { FileAudioIcon, PencilSimpleIcon, TrashIcon } from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";

import { useCrumb } from "@/components/nav/breadcrumb";
import { ConsentPill, SPEAKER_KEYS, type SpeakerDetail } from "@/components/samples/shared";
import { SpeakerBoardWork } from "@/components/speakers/board-work";
import { ConsentList, EditSpeaker, EraseSpeaker } from "@/components/speakers/speaker-panel";
import { Failed, isGone } from "@/components/ui/failed";
import { AsideCard, Facts, PageHeader, PageLayout } from "@/components/ui/page";
import { SkeletonLine } from "@/components/ui/skeleton";
import { Link } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { useSession } from "@/lib/auth";

const kFactRows = 6;

/** One speaker, as face attendance's employee page: consents and samples in the main column, the record and its
 *  actions on the right; erasing the voice is ADMIN's (KEHOACH 1.4, 10.12). */
export default function SpeakerPage() {
  const t = useTranslations("speakers");
  const format = useFormatter();
  const common = useTranslations("common");
  const { id } = useParams<{ id: string }>();
  const { user } = useSession();
  const cache = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [erasing, setErasing] = useState(false);
  const speaker = useQuery({ queryKey: SPEAKER_KEYS.one(id), queryFn: () => api<SpeakerDetail>(`/speakers/${id}`) });
  const held = speaker.data;
  useCrumb(held ? (held.name ?? held.code) : isGone(speaker.error) ? common("goneTitle") : undefined);
  const reread = () => void cache.invalidateQueries({ queryKey: SPEAKER_KEYS.all });

  if (speaker.isError) {
    return (
      <>
        <PageHeader title={t("title")} />
        <Failed onRetry={() => void speaker.refetch()} error={speaker.error} />
      </>
    );
  }

  const erased = held?.erasedAt != null;
  return (
    <>
      <PageHeader
        title={held ? (held.name ?? t("erasedName")) : t("title")}
        description={held ? <span className="font-mono text-base">{held.code}</span> : undefined}
        meta={held ? <ConsentPill state={held.consent} /> : undefined}
      />
      <PageLayout
        aside={
          <AsideCard title={t("factsTitle")}>
            {held ? (
              <Facts
                rows={[
                  [t("code"), <span key="c" className="font-mono">{held.code}</span>],
                  [t("gender"), held.gender ? t(`gender_${held.gender}`) : "—"],
                  [t("region"), held.region ? t(`regionOf_${held.region}`) : "—"],
                  [t("birthYear"), held.birthYear ? String(held.birthYear) : "—"],
                  [t("note"), held.note ?? "—"],
                  [t("added"), format.dateTime(new Date(held.createdAt), "medium")],
                  ...(held.erasedAt ? ([[t("erasedAt"), format.dateTime(new Date(held.erasedAt), "medium")]] as [string, string][]) : []),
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
          held && !erased ? (
            <AsideCard title={t("actionsTitle")}>
              <div className="flex flex-col gap-2">
                <Button variant="secondary" icon={PencilSimpleIcon} className="w-full justify-start" onClick={() => setEditing(true)}>
                  {t("edit")}
                </Button>
                {user?.role === "ADMIN" ? (
                  <Button variant="secondary-destructive" icon={TrashIcon} className="w-full justify-start" onClick={() => setErasing(true)}>
                    {t("erase")}
                  </Button>
                ) : null}
              </div>
            </AsideCard>
          ) : undefined
        }
      >
        <div className="flex flex-col gap-6">
          {held && !erased ? <SpeakerBoardWork speakerId={held.id} /> : null}
          <LayerCard>
            <LayerCard.Secondary>{t("samplesTitle")}</LayerCard.Secondary>
            <LayerCard.Primary className="flex flex-col gap-3">
              {held ? (
                <>
                  <p className="m-0">{t("samplesLine", { total: held.samples, accepted: held.accepted, review: held.review, rejected: held.rejected })}</p>
                  {held.samples > 0 ? (
                    <Link href={`/samples?speakerId=${held.id}`} className="flex items-center gap-1.5 self-start text-sm text-kumo-link hover:underline">
                      <FileAudioIcon size={16} aria-hidden />
                      {t("samplesOpen")}
                    </Link>
                  ) : null}
                </>
              ) : (
                <SkeletonLine minWidth={40} maxWidth={80} />
              )}
            </LayerCard.Primary>
          </LayerCard>
          <LayerCard>
            <LayerCard.Secondary>{t("consentsTitle")}</LayerCard.Secondary>
            <LayerCard.Primary className="p-0">
              {held ? (
                <ConsentList speaker={held} onChanged={reread} />
              ) : (
                <div className="p-4">
                  <SkeletonLine minWidth={40} maxWidth={80} />
                </div>
              )}
            </LayerCard.Primary>
          </LayerCard>
        </div>
      </PageLayout>
      {editing && held ? <EditSpeaker speaker={held} onClose={() => setEditing(false)} onDone={reread} /> : null}
      {erasing && held ? <EraseSpeaker speaker={held} onClose={() => setErasing(false)} onDone={reread} /> : null}
    </>
  );
}
