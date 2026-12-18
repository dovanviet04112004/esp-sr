"use client";

import { Banner, Button, DropdownMenu, LayerCard, LayerDialog } from "@cloudflare/kumo";
import { ArrowRightIcon, DotsThreeIcon, MicrophoneIcon, UserMinusIcon, WarningCircleIcon, XIcon } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";

import { BoardCard } from "@/components/devices/device-cards";
import { useSampleWords, useVoice, type SampleStyle, type SessionRow, type WorkRow, type WorkSpeaker } from "@/components/samples/shared";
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

/** A person on a board's list of recorders, with their part of the board's open work (KEHOACH 10.7). */
export interface Recorder {
  speaker: WorkSpeaker;
  consent: "VALID" | "MISSING";
  sessionId: string | null;
  done: number;
  total: number;
  nextStyle: SampleStyle | null;
  addedAt: string;
  /** The board holds the person's chip voiceprint, as its speaker list says; null before the board reports one. */
  chip: boolean | null;
  /** The server holds their voiceprint for the extractor it runs (KEHOACH 10.18). */
  voiceprint: boolean;
}

/** A person who stopped using the board; the server keeps them and their voice (KEHOACH 10.18). */
export interface LeftRecorder {
  speaker: WorkSpeaker;
  addedAt: string;
  removedAt: string;
}

export interface BoardRecorders {
  work: WorkRow | null;
  people: Recorder[];
  left: LeftRecorder[];
}

export function useRecorders(deviceId: string) {
  return useQuery({
    queryKey: SAMPLE_KEYS.recorders(deviceId),
    queryFn: () => api<BoardRecorders>(`/devices/${encodeURIComponent(deviceId)}/recorders`),
  });
}

/** "26 câu × 5 kiểu × 2 lần": what each person reads in a work. */
export function useWorkSize() {
  const t = useTranslations("boardWork");
  return (work: Pick<WorkRow, "phrases" | "near" | "styles" | "takes">) =>
    t("workSize", { phrases: work.phrases, styles: work.styles.length, takes: work.takes, near: work.near });
}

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

/** Huỷ việc thu: the board's work closes with every open part of it; samples kept stay. */
export function CloseWork({ work, onClose, onDone }: { work: WorkRow | null; onClose: () => void; onDone?: () => void }) {
  const t = useTranslations("boardWork");
  const common = useTranslations("common");
  const faultOf = useFault();
  const notify = useNotify();
  const cache = useQueryClient();
  const board = work ? (work.device.name ?? work.device.deviceId) : "";
  const close = useMutation({
    mutationFn: (id: string) => api<WorkRow>(`/recording/work/${id}/close`, { method: "POST" }),
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: SAMPLE_KEYS.all });
      notify.done(t("workClosed", { board }));
      onDone?.();
      onClose();
    },
    onError: shownInline,
  });
  return (
    <LayerDialog.Alert
      open={work !== null}
      onOpenChange={(open) => {
        if (!open) {
          close.reset();
          onClose();
        }
      }}
      dismissDisabled={close.isPending}
    >
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("closeWorkTitle", { board })}</LayerDialog.Title>
        <LayerDialog.Description>{t("closeWorkWarn")}</LayerDialog.Description>
        <LayerDialog.Body>
          {close.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(close.error)} /> : <span />}
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary variant="destructive" loading={close.isPending} onClick={() => work && close.mutate(work.id)}>
            {t("closeWork")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Alert>
  );
}

/** Thu trên board of one person's page: the boards they have work on and how far they are. */
export function SpeakerBoardWork({ speakerId }: { speakerId: string }) {
  const t = useTranslations("boardWork");
  const words = useSampleWords();
  const work = useQuery({
    queryKey: SAMPLE_KEYS.sessions(`speakerId=${speakerId}&source=BOARD&open=true`),
    queryFn: () => api<Page<SessionRow>>(`/recording/sessions?speakerId=${speakerId}&source=BOARD&open=true&take=${kWorkTake}`),
  });
  const [removing, setRemoving] = useState<SessionRow | null>(null);
  const rows = work.data?.rows ?? [];
  return (
    <LayerCard>
      <LayerCard.Secondary>{t("speakerTitle")}</LayerCard.Secondary>
      <LayerCard.Primary className="p-0">
        {!work.data ? (
          <div className="p-4">
            <SkeletonLine minWidth={30} maxWidth={60} />
          </div>
        ) : rows.length === 0 ? (
          <p className="m-0 p-4 text-pretty text-kumo-subtle">{t("speakerNone")}</p>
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
      <TakeOff
        who={removing ? { deviceId: removing.device?.deviceId ?? "", speakerId, name: words.speaker(removing.speaker), board: removing.device?.name ?? removing.device?.deviceId ?? "" } : null}
        onClose={() => setRemoving(null)}
      />
    </LayerCard>
  );
}

/** Người thu trên board này: the board's open work, and its people, added by its owner on the board's page, with their
 *  voice, consent, the style they are at and how far they are; staff give work on the Giao thu page and take people off,
 *  the owner looks; a board not linked to an account records nothing (KEHOACH 10.7). */
export function BoardRecordersCard({ deviceId, board, staff, owned }: { deviceId: string; board: string; staff: boolean; owned: boolean }) {
  const t = useTranslations("boardWork");
  const format = useFormatter();
  const words = useSampleWords();
  const voice = useVoice();
  const size = useWorkSize();
  const router = useRouter();
  const held = useRecorders(deviceId);
  const [removing, setRemoving] = useState<Recorder | null>(null);
  const [closing, setClosing] = useState<WorkRow | null>(null);
  const work = held.data?.work ?? null;
  const rows = held.data?.people ?? [];
  const busy = rows.filter((one) => one.sessionId !== null).length;
  const summary = !held.data ? undefined : work ? t("summaryWork", { count: busy }) : t("summaryNoWork");
  return (
    <BoardCard
      title={t("boardTitle")}
      summary={summary}
      section="recorders"
      action={
        staff && owned ? (
          <Button variant="secondary" size="sm" icon={MicrophoneIcon} onClick={() => router.push(`/record/give?device=${encodeURIComponent(deviceId)}`)}>
            {t("assignHere")}
          </Button>
        ) : undefined
      }
    >
      {held.isError ? (
        <Failed onRetry={() => void held.refetch()} />
      ) : !held.data ? (
        <SkeletonLine minWidth={30} maxWidth={60} />
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-kumo-tint px-3 py-2.5">
            <span className="flex min-w-0 flex-col">
              <span className="font-medium">{work ? size(work) : t("noWork")}</span>
              <span className="text-sm text-pretty text-kumo-subtle">
                {work
                  ? t("workGiven", { at: format.dateTime(new Date(work.openedAt), { dateStyle: "short", timeStyle: "short" }) })
                  : owned
                    ? t("noWorkHint")
                    : t("noOwnerHint")}
              </span>
            </span>
            {staff && work ? (
              <Button variant="ghost" size="sm" icon={XIcon} onClick={() => setClosing(work)}>
                {t("closeWork")}
              </Button>
            ) : null}
          </div>
          {!owned ? null : rows.length === 0 ? (
            <p className="m-0 text-pretty text-kumo-subtle">{t("boardNone")}</p>
          ) : (
            <ul className="-my-1 m-0 flex list-none flex-col p-0">
              {rows.map((one) => {
                const name = words.speaker(one.speaker);
                const said = voice(one.speaker);
                return (
                  <li key={one.speaker.id} className="flex items-center gap-3 border-b border-kumo-hairline py-2 last:border-0">
                    <span className="flex min-w-0 flex-1 flex-col">
                      {staff ? (
                        <Link href={`/speakers/${one.speaker.id}`} className="truncate font-medium text-kumo-link hover:underline">
                          {name}
                        </Link>
                      ) : (
                        <span className="truncate font-medium">{name}</span>
                      )}
                      <span className="text-sm text-kumo-subtle tabular-nums">
                        {[
                          said || null,
                          one.sessionId
                            ? one.nextStyle
                              ? t("progressAt", { done: one.done, total: one.total, style: words.style(one.nextStyle) })
                              : t("progress", { done: one.done, total: one.total })
                            : t("partNone"),
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                      <span className="text-sm text-kumo-subtle">
                        {[
                          one.chip === null ? null : one.chip ? t("voiceChip") : t("voiceChipNone"),
                          one.voiceprint ? t("voiceServer") : t("voiceServerNone"),
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </span>
                    {one.consent !== "VALID" ? <StatePill tone="bad">{t("consentMissing")}</StatePill> : null}
                    {staff ? (
                      <DropdownMenu>
                        <DropdownMenu.Trigger render={<Button variant="ghost" size="sm" shape="square" icon={DotsThreeIcon} aria-label={t("rowActions", { name })} />} />
                        <DropdownMenu.Content align="end">
                          {one.sessionId ? (
                            <DropdownMenu.Item icon={ArrowRightIcon} onClick={() => router.push(`/record?session=${one.sessionId}`)}>
                              {t("see")}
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
          {held.data.left.length > 0 ? (
            <details className="text-sm">
              <summary className="cursor-pointer py-1 text-kumo-subtle">{t("leftTitle", { count: held.data.left.length })}</summary>
              <ul className="m-0 flex list-none flex-col p-0">
                {held.data.left.map((one) => (
                  <li key={one.speaker.id} className="flex items-center justify-between gap-3 border-b border-kumo-hairline py-2 last:border-0">
                    {staff ? (
                      <Link href={`/speakers/${one.speaker.id}`} className="truncate text-kumo-link hover:underline">
                        {words.speaker(one.speaker)}
                      </Link>
                    ) : (
                      <span className="truncate">{words.speaker(one.speaker)}</span>
                    )}
                    <span className="shrink-0 text-kumo-subtle tabular-nums">
                      {t("leftAt", { at: format.dateTime(new Date(one.removedAt), { dateStyle: "short" }) })}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </>
      )}
      {owned ? <p className="m-0 text-sm text-pretty text-kumo-subtle">{t("boardHint")}</p> : null}
      <TakeOff
        who={removing ? { deviceId, speakerId: removing.speaker.id, name: words.speaker(removing.speaker), board } : null}
        onClose={() => setRemoving(null)}
      />
      <CloseWork work={closing} onClose={() => setClosing(null)} />
    </BoardCard>
  );
}

/** Gỡ khỏi board: the person leaves the board's list and their open part there closes; samples already kept stay. */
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
