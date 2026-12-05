"use client";

import { Button, LayerCard } from "@cloudflare/kumo";
import { ArrowRightIcon, CpuIcon, UserPlusIcon, XIcon } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { useSampleWords, type SessionRow } from "@/components/samples/shared";
import { AssignToBoard } from "@/components/speakers/assign-dialog";
import { useNotify } from "@/components/ui/notify";
import { StatePill } from "@/components/ui/pill";
import { SkeletonLine } from "@/components/ui/skeleton";
import { Link } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { SAMPLE_KEYS, type Page } from "@/lib/socket";

// Open work of one person or one board: a handful at most, so one page holds it (KEHOACH 10.7).
const kWorkTake = 20;

function useBoardWork(filter: string) {
  return useQuery({
    queryKey: SAMPLE_KEYS.sessions(`${filter}&source=BOARD&open=true`),
    queryFn: () => api<Page<SessionRow>>(`/recording/sessions?${filter}&source=BOARD&open=true&take=${kWorkTake}`),
  });
}

function useTakeOff() {
  const t = useTranslations("boardWork");
  const cache = useQueryClient();
  const notify = useNotify();
  return useMutation({
    mutationFn: (session: SessionRow) => api<SessionRow>(`/recording/sessions/${session.id}/close`, { method: "POST" }),
    onSuccess: (_, session) => {
      void cache.invalidateQueries({ queryKey: SAMPLE_KEYS.all });
      notify.done(t("takenOff", { name: session.speaker.name ?? session.speaker.code }));
    },
    onError: notify.failed,
  });
}

function Progress({ session }: { session: SessionRow }) {
  const t = useTranslations("boardWork");
  return (
    <span className="shrink-0 text-sm text-kumo-subtle tabular-nums">{t("progress", { done: session.done, total: session.total })}</span>
  );
}

/** Thu trên board of one person's page: the boards they have work on, how far they are, and the way to give more. */
export function SpeakerBoardWork({ speakerId, canRecord }: { speakerId: string; canRecord: boolean }) {
  const t = useTranslations("boardWork");
  const work = useBoardWork(`speakerId=${speakerId}`);
  const takeOff = useTakeOff();
  const [giving, setGiving] = useState(false);
  const rows = work.data?.rows ?? [];
  return (
    <LayerCard>
      <LayerCard.Secondary className="justify-between">
        <span>{t("speakerTitle")}</span>
        {canRecord ? (
          <Button variant="ghost" size="sm" icon={CpuIcon} onClick={() => setGiving(true)}>
            {t("assignOne")}
          </Button>
        ) : null}
      </LayerCard.Secondary>
      <LayerCard.Primary className="p-0">
        {!work.data ? (
          <div className="p-4">
            <SkeletonLine minWidth={30} maxWidth={60} />
          </div>
        ) : rows.length === 0 ? (
          <p className="m-0 p-4 text-pretty text-kumo-subtle">{canRecord ? t("speakerNone") : t("speakerNoConsent")}</p>
        ) : (
          <ul className="m-0 flex list-none flex-col p-0">
            {rows.map((one) => (
              <li key={one.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-kumo-hairline px-4 py-2 last:border-0">
                <span className="flex min-w-0 items-center gap-2">
                  <Link href={`/devices/${one.device?.deviceId ?? ""}`} className="truncate font-medium text-kumo-link hover:underline">
                    {one.device?.name ?? one.device?.deviceId}
                  </Link>
                  <StatePill tone={one.device?.online ? "good" : "idle"}>{one.device?.online ? t("online") : t("offline")}</StatePill>
                </span>
                <span className="ml-auto flex items-center gap-2">
                  <Progress session={one} />
                  <Button variant="ghost" size="sm" icon={XIcon} loading={takeOff.isPending && takeOff.variables?.id === one.id} onClick={() => takeOff.mutate(one)}>
                    {t("takeOff")}
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </LayerCard.Primary>
      {giving ? <AssignToBoard speakerIds={[speakerId]} onClose={() => setGiving(false)} /> : null}
    </LayerCard>
  );
}

/** Thu mẫu of a board's page: who waits to record on it, how far each is, and giving it more people (KEHOACH 10.7). */
export function BoardWaitingCard({ deviceId }: { deviceId: string }) {
  const t = useTranslations("boardWork");
  const words = useSampleWords();
  const work = useBoardWork(`deviceId=${encodeURIComponent(deviceId)}`);
  const takeOff = useTakeOff();
  const [giving, setGiving] = useState(false);
  const rows = work.data?.rows ?? [];
  return (
    <LayerCard>
      <LayerCard.Secondary className="justify-between">
        <span>{t("boardTitle")}</span>
        <Button variant="ghost" size="sm" icon={UserPlusIcon} onClick={() => setGiving(true)}>
          {t("assignHere")}
        </Button>
      </LayerCard.Secondary>
      <LayerCard.Primary className="p-0">
        {!work.data ? (
          <div className="p-4">
            <SkeletonLine minWidth={30} maxWidth={60} />
          </div>
        ) : rows.length === 0 ? (
          <p className="m-0 p-4 text-pretty text-kumo-subtle">{t("boardNone")}</p>
        ) : (
          <ul className="m-0 flex list-none flex-col p-0">
            {rows.map((one) => (
              <li key={one.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-kumo-hairline px-4 py-2 last:border-0">
                <Link href={`/speakers/${one.speaker.id}`} className="min-w-0 truncate font-medium text-kumo-link hover:underline">
                  {words.speaker(one.speaker)}
                </Link>
                <span className="ml-auto flex items-center gap-2">
                  <Progress session={one} />
                  <Link href={`/record?session=${one.id}`} className="inline-flex min-h-8 items-center gap-1 px-2 text-sm text-kumo-link hover:underline">
                    {t("see")}
                    <ArrowRightIcon size={14} />
                  </Link>
                  <Button variant="ghost" size="sm" icon={XIcon} loading={takeOff.isPending && takeOff.variables?.id === one.id} onClick={() => takeOff.mutate(one)}>
                    {t("takeOff")}
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </LayerCard.Primary>
      {giving ? <AssignToBoard deviceId={deviceId} onClose={() => setGiving(false)} /> : null}
    </LayerCard>
  );
}
