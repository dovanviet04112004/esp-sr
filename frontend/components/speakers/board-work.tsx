"use client";

import { Banner, Button, DropdownMenu, LayerCard, LayerDialog } from "@cloudflare/kumo";
import { ArrowRightIcon, CpuIcon, DotsThreeIcon, MicrophoneIcon, UserMinusIcon, WarningCircleIcon, XIcon } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { useSampleWords, type SessionRow } from "@/components/samples/shared";
import { AssignToBoard, useRecorders, type Recorder } from "@/components/speakers/assign-dialog";
import { Failed } from "@/components/ui/failed";
import { shownInline, useNotify } from "@/components/ui/notify";
import { StatePill } from "@/components/ui/pill";
import { SkeletonLine } from "@/components/ui/skeleton";
import { Link, useRouter } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { useFault } from "@/lib/fault";
import { SAMPLE_KEYS, type Page } from "@/lib/socket";

// Open work of one person: a handful of boards at most, so one page holds it.
const kWorkTake = 20;

function useTakeOff() {
  const t = useTranslations("boardWork");
  const cache = useQueryClient();
  const notify = useNotify();
  return useMutation({
    mutationFn: ({ deviceId, speakerId }: { deviceId: string; speakerId: string; name: string }) =>
      api<void>(`/devices/${encodeURIComponent(deviceId)}/recorders/${speakerId}`, { method: "DELETE" }),
    onSuccess: (_, gone) => {
      void cache.invalidateQueries({ queryKey: SAMPLE_KEYS.all });
      notify.done(t("takenOff", { name: gone.name }));
    },
    onError: shownInline,
  });
}

function useCancelWork() {
  const t = useTranslations("boardWork");
  const cache = useQueryClient();
  const notify = useNotify();
  return useMutation({
    mutationFn: ({ sessionId }: { sessionId: string; name: string }) => api<SessionRow>(`/recording/sessions/${sessionId}/close`, { method: "POST" }),
    onSuccess: (_, done) => {
      void cache.invalidateQueries({ queryKey: SAMPLE_KEYS.all });
      notify.done(t("cancelled", { name: done.name }));
    },
    onError: notify.failed,
  });
}

/** Thu trên board of one person's page: the boards they have work on, how far they are, and the way to give more. */
export function SpeakerBoardWork({ speakerId, canRecord }: { speakerId: string; canRecord: boolean }) {
  const t = useTranslations("boardWork");
  const words = useSampleWords();
  const work = useQuery({
    queryKey: SAMPLE_KEYS.sessions(`speakerId=${speakerId}&source=BOARD&open=true`),
    queryFn: () => api<Page<SessionRow>>(`/recording/sessions?speakerId=${speakerId}&source=BOARD&open=true&take=${kWorkTake}`),
  });
  const [giving, setGiving] = useState(false);
  const [removing, setRemoving] = useState<SessionRow | null>(null);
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
                  <Link href={`/devices/${one.device?.deviceId ?? ""}?tab=commands`} className="truncate font-medium text-kumo-link hover:underline">
                    {one.device?.name ?? one.device?.deviceId}
                  </Link>
                  <StatePill tone={one.device?.online ? "good" : "idle"}>{one.device?.online ? t("online") : t("offline")}</StatePill>
                </span>
                <span className="ml-auto flex items-center gap-2">
                  <span className="shrink-0 text-sm text-kumo-subtle tabular-nums">{t("progress", { done: one.done, total: one.total })}</span>
                  <Button variant="ghost" size="sm" icon={XIcon} onClick={() => setRemoving(one)}>
                    {t("takeOff")}
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </LayerCard.Primary>
      {giving ? <AssignToBoard speakerIds={[speakerId]} onClose={() => setGiving(false)} /> : null}
      <TakeOff
        who={removing ? { deviceId: removing.device?.deviceId ?? "", speakerId, name: words.speaker(removing.speaker), board: removing.device?.name ?? removing.device?.deviceId ?? "" } : null}
        onClose={() => setRemoving(null)}
      />
    </LayerCard>
  );
}

const free = (one: Recorder) => one.consent === "VALID" && one.sessionId === null;

/** Người thu trên board này: the people given work on a board, their consent, the style they are at and how far they are;
 *  staff give work, which is how people join, cancel it and take them off; the owner only looks (KEHOACH 10.7). */
export function BoardRecordersCard({ deviceId, board, staff }: { deviceId: string; board: string; staff: boolean }) {
  const t = useTranslations("boardWork");
  const words = useSampleWords();
  const router = useRouter();
  const recorders = useRecorders(deviceId);
  const cancel = useCancelWork();
  const [giving, setGiving] = useState<string[] | "list" | null>(null);
  const [removing, setRemoving] = useState<Recorder | null>(null);
  const rows = recorders.data ?? [];
  return (
    <LayerCard>
      <LayerCard.Secondary className="justify-between">
        <span>{rows.length > 0 ? t("boardTitleCount", { count: rows.length }) : t("boardTitle")}</span>
        {staff ? (
          <Button variant="ghost" size="sm" icon={MicrophoneIcon} onClick={() => setGiving("list")}>
            {t("assignHere")}
          </Button>
        ) : null}
      </LayerCard.Secondary>
      <LayerCard.Primary className="flex flex-col p-0">
        {recorders.isError ? (
          <div className="p-4">
            <Failed onRetry={() => void recorders.refetch()} />
          </div>
        ) : !recorders.data ? (
          <div className="p-4">
            <SkeletonLine minWidth={30} maxWidth={60} />
          </div>
        ) : rows.length === 0 ? (
          <p className="m-0 p-4 text-pretty text-kumo-subtle">{staff ? t("boardNone") : t("boardNoneOwner")}</p>
        ) : (
          <ul className="m-0 flex list-none flex-col p-0">
            {rows.map((one) => {
              const name = words.speaker(one.speaker);
              return (
                <li key={one.speaker.id} className="flex items-center gap-3 border-b border-kumo-hairline px-4 py-2 last:border-0">
                  <span className="flex min-w-0 flex-1 flex-col">
                    {staff ? (
                      <Link href={`/speakers/${one.speaker.id}`} className="truncate font-medium text-kumo-link hover:underline">
                        {name}
                      </Link>
                    ) : (
                      <span className="truncate font-medium">{name}</span>
                    )}
                    <span className="text-sm text-kumo-subtle tabular-nums">
                      {one.sessionId
                        ? one.nextStyle
                          ? t("progressAt", { done: one.done, total: one.total, style: words.style(one.nextStyle) })
                          : t("progress", { done: one.done, total: one.total })
                        : t("noWork")}
                    </span>
                  </span>
                  {one.consent !== "VALID" ? <StatePill tone="bad">{t("consentMissing")}</StatePill> : null}
                  {staff ? (
                    <DropdownMenu>
                      <DropdownMenu.Trigger render={<Button variant="ghost" size="sm" shape="square" icon={DotsThreeIcon} aria-label={t("rowActions", { name })} />} />
                      <DropdownMenu.Content align="end">
                        {free(one) ? (
                          <DropdownMenu.Item icon={MicrophoneIcon} onClick={() => setGiving([one.speaker.id])}>
                            {t("assignRow")}
                          </DropdownMenu.Item>
                        ) : null}
                        {one.sessionId ? (
                          <DropdownMenu.Item icon={ArrowRightIcon} onClick={() => router.push(`/record?session=${one.sessionId}`)}>
                            {t("see")}
                          </DropdownMenu.Item>
                        ) : null}
                        {one.sessionId ? (
                          <DropdownMenu.Item icon={XIcon} onClick={() => one.sessionId && cancel.mutate({ sessionId: one.sessionId, name })}>
                            {t("cancel")}
                          </DropdownMenu.Item>
                        ) : null}
                        <DropdownMenu.Item icon={UserMinusIcon} variant="danger" onClick={() => setRemoving(one)}>
                          {t("takeOff")}
                        </DropdownMenu.Item>
                      </DropdownMenu.Content>
                    </DropdownMenu>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
        <p className="m-0 border-t border-kumo-hairline px-4 py-2.5 text-sm text-pretty text-kumo-subtle">{t("boardHint")}</p>
      </LayerCard.Primary>
      {giving !== null ? <AssignToBoard deviceId={deviceId} speakerIds={giving === "list" ? undefined : giving} onClose={() => setGiving(null)} /> : null}
      <TakeOff
        who={removing ? { deviceId, speakerId: removing.speaker.id, name: words.speaker(removing.speaker), board } : null}
        onClose={() => setRemoving(null)}
      />
    </LayerCard>
  );
}

/** Gỡ khỏi board: the person leaves the board's list and their open work there closes; samples already kept stay. */
function TakeOff({ who, onClose }: { who: { deviceId: string; speakerId: string; name: string; board: string } | null; onClose: () => void }) {
  const t = useTranslations("boardWork");
  const common = useTranslations("common");
  const faultOf = useFault();
  const takeOff = useTakeOff();
  return (
    <LayerDialog.Alert
      open={who !== null}
      onOpenChange={(open) => {
        if (!open) {
          takeOff.reset();
          onClose();
        }
      }}
      dismissDisabled={takeOff.isPending}
    >
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("takeOffTitle", { name: who?.name ?? "", board: who?.board ?? "" })}</LayerDialog.Title>
        <LayerDialog.Description>{t("takeOffWarn")}</LayerDialog.Description>
        <LayerDialog.Body>
          {takeOff.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(takeOff.error)} /> : <span />}
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary variant="destructive" loading={takeOff.isPending} onClick={() => who && takeOff.mutate(who, { onSuccess: onClose })}>
            {t("takeOff")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Alert>
  );
}
