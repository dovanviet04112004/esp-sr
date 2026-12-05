"use client";

import { Banner, Button, cn, Collapsible, LayerCard, LayerDialog, Meter } from "@cloudflare/kumo";
import { CaretDownIcon, CheckCircleIcon, StopCircleIcon, XIcon } from "@phosphor-icons/react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import { Suspense, useState } from "react";

import { mediaUrl } from "@/components/captures/shared";
import { RecordingHead } from "@/components/recording/recording-tabs";
import {
  SampleStatusPill,
  useSampleWords,
  useVoice,
  type SampleCounts,
  type SampleRow,
  type SessionDetail,
  type SessionSlot,
  type Verdicts,
  type WorkDetail,
  type WorkRow,
} from "@/components/samples/shared";
import { CloseWork, useWorkSize } from "@/components/speakers/board-work";
import { SpeakerDialog } from "@/components/speakers/speaker-panel";
import { Failed } from "@/components/ui/failed";
import { useNotify } from "@/components/ui/notify";
import { AsideCard, PageLayout } from "@/components/ui/page";
import { StatePill } from "@/components/ui/pill";
import { SkeletonLine } from "@/components/ui/skeleton";
import { Link } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { SAMPLE_KEYS, type Page } from "@/lib/socket";
import { useUrlState } from "@/lib/url-state";

const DEFAULTS = { session: "", person: "" };
const kPage = 50;
const kPercent = 100;

const slotKey = (slot: Pick<SessionSlot, "phraseId" | "style" | "take">) => `${slot.phraseId}|${slot.style}|${slot.take}`;
const percentOf = (done: number, total: number) => (total === 0 ? 0 : Math.round((done / total) * kPercent));

function Record() {
  const t = useTranslations("record");
  const [url, setUrl] = useUrlState(DEFAULTS);
  return (
    <>
      <RecordingHead lead={t("lead")} />
      <OpenWork onPerson={(session) => setUrl({ session })} />
      {url.session ? <PersonSamples id={url.session} onClose={() => setUrl({ session: "" })} onPerson={(person) => setUrl({ session: "", person })} /> : null}
      {url.person ? <SpeakerDialog id={url.person} onClose={() => setUrl({ person: "" })} /> : null}
    </>
  );
}

/** "Đạt 120 · Thu lại 8 · Chờ duyệt 5": what the check made of the samples, the counts that are there. */
function useVerdictLine() {
  const t = useTranslations("record");
  return (verdicts: Verdicts) =>
    [
      t("verdictAccepted", { count: verdicts.accepted }),
      verdicts.rejected > 0 ? t("verdictRejected", { count: verdicts.rejected }) : null,
      verdicts.review > 0 ? t("verdictReview", { count: verdicts.review }) : null,
      verdicts.checking > 0 ? t("verdictChecking", { count: verdicts.checking }) : null,
    ]
      .filter(Boolean)
      .join(" · ");
}

/** The work open on boards, one folding row a board, newest first; a row opens in place with the board's recorders. */
function OpenWork({ onPerson }: { onPerson: (session: string) => void }) {
  const t = useTranslations("record");
  const [closing, setClosing] = useState<WorkRow | null>(null);
  const works = useInfiniteQuery({
    queryKey: SAMPLE_KEYS.works("open=true"),
    initialPageParam: 0,
    queryFn: ({ pageParam }) => api<Page<WorkRow>>(`/recording/work?open=true&skip=${pageParam}&take=${kPage}`),
    getNextPageParam: (last, pages) => {
      const shown = pages.reduce((sum, one) => sum + one.rows.length, 0);
      return shown < last.total ? shown : undefined;
    },
  });
  const rows = works.data?.pages.flatMap((page) => page.rows);
  return (
    <PageLayout aside={<HowToRecord />}>
      {works.isError ? (
        <Failed onRetry={() => void works.refetch()} />
      ) : !rows ? (
        <LayerCard className="flex flex-col gap-4 p-4">
          {Array.from({ length: 3 }, (_, at) => (
            <SkeletonLine key={at} minWidth={40} maxWidth={90} />
          ))}
        </LayerCard>
      ) : rows.length === 0 ? (
        <LayerCard className="flex flex-col gap-1 p-4">
          <span className="font-medium">{t("openNone")}</span>
          <span className="text-sm text-pretty text-kumo-subtle">{t("openNoneHint")}</span>
        </LayerCard>
      ) : (
        <div className="flex flex-col gap-3">
          <LayerCard className="overflow-hidden p-0">
            <ul className="m-0 flex list-none flex-col divide-y divide-kumo-hairline p-0">
              {rows.map((one) => (
                <WorkItem key={one.id} work={one} onPerson={onPerson} onClose={() => setClosing(one)} />
              ))}
            </ul>
          </LayerCard>
          {works.hasNextPage ? (
            <Button variant="ghost" size="sm" className="self-start" loading={works.isFetchingNextPage} onClick={() => void works.fetchNextPage()}>
              {t("more", { shown: rows.length, total: works.data?.pages[0]?.total ?? rows.length })}
            </Button>
          ) : null}
        </div>
      )}
      <CloseWork work={closing} onClose={() => setClosing(null)} />
    </PageLayout>
  );
}

// One board's work as a row: what each person reads, who signed up, how far and how well; open, its recorders.
function WorkItem({ work, onPerson, onClose }: { work: WorkRow; onPerson: (session: string) => void; onClose: () => void }) {
  const t = useTranslations("record");
  const format = useFormatter();
  const words = useSampleWords();
  const voice = useVoice();
  const size = useWorkSize();
  const verdictLine = useVerdictLine();
  const [open, setOpen] = useState(false);
  const detail = useQuery({ queryKey: SAMPLE_KEYS.work(work.id), enabled: open, queryFn: () => api<WorkDetail>(`/recording/work/${work.id}`) });
  const percent = percentOf(work.done, work.total);
  return (
    <li>
      <Collapsible.Root open={open} onOpenChange={setOpen}>
        <Collapsible.Trigger className="flex min-h-16 w-full items-center gap-3 px-4 py-3 text-start hover:bg-kumo-tint focus-visible:ring-2 focus-visible:ring-kumo-brand focus-visible:outline-none focus-visible:ring-inset">
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate font-medium">{work.device.name ?? work.device.deviceId}</span>
              <StatePill tone={work.device.online ? "good" : "idle"}>{work.device.online ? t("boardOnline") : t("boardGone")}</StatePill>
            </span>
            <span className="truncate text-sm text-kumo-subtle">
              {size(work)} · {t("peopleCount", { count: work.people })}
              {work.people > 0 ? ` · ${verdictLine(work.verdicts)}` : ""}
            </span>
          </span>
          <span className="shrink-0 text-sm font-medium tabular-nums">{percent}%</span>
          <CaretDownIcon size={16} className={cn("shrink-0 text-kumo-subtle transition-transform", open && "rotate-180")} aria-hidden />
        </Collapsible.Trigger>
        <Collapsible.Panel className="flex flex-col gap-3 px-4 pt-1 pb-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm text-kumo-subtle">
              {t("givenAt", { at: format.dateTime(new Date(work.openedAt), { dateStyle: "short", timeStyle: "short" }) })}
              {work.openedBy ? ` · ${work.openedBy}` : null} ·{" "}
              <Link href={`/devices/${work.device.deviceId}`} className="text-kumo-link hover:underline">
                {t("openBoard")}
              </Link>
            </span>
            <Button variant="ghost" size="sm" icon={XIcon} onClick={onClose}>
              {t("closeWork")}
            </Button>
          </div>
          <Meter label={t("progressLabel")} value={percent} customValue={t("progress", { done: work.done, total: work.total })} />
          {detail.isError ? (
            <Failed onRetry={() => void detail.refetch()} />
          ) : !detail.data ? (
            <SkeletonLine minWidth={40} maxWidth={80} />
          ) : detail.data.recorders.length === 0 ? (
            <p className="m-0 text-sm text-pretty text-kumo-subtle">{t("peopleNone")}</p>
          ) : (
            <ul className="m-0 flex list-none flex-col divide-y divide-kumo-hairline rounded-lg border border-kumo-hairline p-0">
              {detail.data.recorders.map((one) => (
                <li key={one.sessionId}>
                  <button type="button" className="flex min-h-12 w-full items-center gap-3 px-3 py-2 text-start hover:bg-kumo-tint" onClick={() => onPerson(one.sessionId)}>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate font-medium">{words.speaker(one.speaker)}</span>
                      <span className="truncate text-sm text-kumo-subtle">
                        {[
                          voice(one.speaker) || null,
                          one.open ? (one.nextStyle ? t("atStyle", { style: words.style(one.nextStyle) }) : t("allDone")) : t("partClosed"),
                          verdictLine(one.verdicts),
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </span>
                    {one.consent !== "VALID" ? <StatePill tone="bad">{t("consentMissing")}</StatePill> : null}
                    <span className="shrink-0 text-sm tabular-nums">{t("progress", { done: one.done, total: one.total })}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Collapsible.Panel>
      </Collapsible.Root>
    </li>
  );
}

/** The right column of Thu mẫu: the three steps of recording, and the samples waiting for a person to hear them. */
function HowToRecord() {
  const t = useTranslations("record");
  const counts = useQuery({ queryKey: SAMPLE_KEYS.counts("record"), queryFn: () => api<SampleCounts>("/samples/counts") });
  return (
    <>
      <AsideCard title={t("howTitle")}>
        <ol className="m-0 flex list-decimal flex-col gap-2 ps-5 text-sm text-pretty">
          <li>{t("how1")}</li>
          <li>{t("how2")}</li>
          <li>{t("how3")}</li>
        </ol>
      </AsideCard>
      <AsideCard title={t("reviewTitle")}>
        {!counts.data ? (
          <SkeletonLine minWidth={40} maxWidth={70} />
        ) : (
          <div className="flex flex-col gap-2">
            <p className="m-0 text-pretty">{t("reviewCount", { count: counts.data.REVIEW })}</p>
            {counts.data.REVIEW > 0 ? (
              <Link href="/samples/review" className="text-sm text-kumo-link hover:underline">
                {t("reviewOpen")}
              </Link>
            ) : null}
          </div>
        )}
      </AsideCard>
    </>
  );
}

/** One recorder's part in a dialog over the list: progress, what the check made of it, every slot with its sample. */
function PersonSamples({ id, onClose, onPerson }: { id: string; onClose: () => void; onPerson: (speakerId: string) => void }) {
  const t = useTranslations("record");
  const common = useTranslations("common");
  const words = useSampleWords();
  const notify = useNotify();
  const cache = useQueryClient();
  const [shown, setShown] = useState<string | null>(null);
  const session = useQuery({ queryKey: SAMPLE_KEYS.session(id), queryFn: () => api<SessionDetail>(`/recording/sessions/${id}`) });
  const held = session.data;
  const open = held ? held.closedAt === null : false;
  const close = useMutation({
    mutationFn: () => api<SessionDetail>(`/recording/sessions/${id}/close`, { method: "POST" }),
    onSuccess: () => void cache.invalidateQueries({ queryKey: SAMPLE_KEYS.all }),
    onError: notify.failed,
  });
  const picked = held?.slots.find((slot) => slotKey(slot) === shown)?.sample ?? null;
  return (
    <LayerDialog.Root open onOpenChange={(next) => (next ? null : onClose())}>
      <LayerDialog.Content size="xl" closeLabel={common("close")}>
        <LayerDialog.Title>{held ? words.speaker(held.speaker) : t("personLoading")}</LayerDialog.Title>
        <LayerDialog.Description>
          {held?.device ? t("throughBoard", { board: held.device.name ?? held.device.deviceId }) : t("personLead")}
        </LayerDialog.Description>
        <LayerDialog.Body>
          {session.isError ? (
            <Failed onRetry={() => void session.refetch()} />
          ) : !held ? (
            <SkeletonLine minWidth={40} maxWidth={80} />
          ) : (
            <div className="flex flex-col gap-4">
              <div className="flex flex-wrap items-end gap-3">
                <div className="min-w-0 grow">
                  <Meter label={t("progressLabel")} value={percentOf(held.done, held.total)} customValue={t("progress", { done: held.done, total: held.total })} />
                </div>
                {open ? (
                  <Button variant="secondary" size="sm" icon={StopCircleIcon} loading={close.isPending} onClick={() => close.mutate()}>
                    {t("close")}
                  </Button>
                ) : null}
              </div>
              {open ? null : (
                <Banner variant="default" icon={<CheckCircleIcon weight="fill" />} title={held.done === held.total ? t("finished") : t("closed")} description={t("closedHint")} />
              )}
              {picked ? <SlotSample sample={picked} /> : <p className="m-0 text-sm text-pretty text-kumo-subtle">{t("slotsHint")}</p>}
              <ul className="m-0 flex max-h-[50vh] list-none flex-col overflow-y-auto rounded-lg border border-kumo-hairline p-0">
                {held.phrases.map((one) => (
                  <li key={one.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-kumo-hairline px-3 py-2 last:border-0">
                    <span className="min-w-0 grow basis-40 truncate">{one.text}</span>
                    <span className="flex flex-wrap gap-1.5">
                      {held.slots
                        .filter((slot) => slot.phraseId === one.id)
                        .map((slot) => (
                          <SlotChip key={slotKey(slot)} slot={slot} current={slotKey(slot) === shown} onPick={() => setShown(slotKey(slot))} />
                        ))}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("close")}>
          <LayerDialog.Actions.Primary disabled={!held} onClick={() => held && onPerson(held.speaker.id)}>
            {t("openPerson")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}

// A slot as a small button: its style and take, its state in colour; one holding a sample opens it above.
function SlotChip({ slot, current, onPick }: { slot: SessionSlot; current: boolean; onPick: () => void }) {
  const t = useTranslations("record");
  const words = useSampleWords();
  const status = slot.sample?.status;
  const tone =
    status === "ACCEPTED"
      ? "border-kumo-success text-kumo-success"
      : status === "REJECTED"
        ? "border-kumo-danger text-kumo-danger"
        : status === "REVIEW" || status === "PENDING"
          ? "border-kumo-warning text-kumo-warning"
          : "border-kumo-hairline text-kumo-subtle";
  return (
    <button
      type="button"
      disabled={!slot.sample}
      onClick={onPick}
      title={status ? t(`slotState_${status}`) : t("slotFree")}
      className={cn("min-h-8 rounded-full border px-2.5 text-xs font-medium", tone, current && "ring-2 ring-kumo-brand", slot.sample ? "hover:bg-kumo-tint" : "cursor-default")}
    >
      {words.style(slot.style)}
      {slot.take > 1 ? ` ${slot.take}` : ""}
    </button>
  );
}

// The sample a slot holds: how it was judged, the words the machine heard, and a player to hear it back.
function SlotSample({ sample }: { sample: SampleRow }) {
  const t = useTranslations("record");
  const words = useSampleWords();
  return (
    <LayerCard>
      <LayerCard.Secondary className="justify-between">
        <span>{t("sampleTitle")}</span>
        <SampleStatusPill status={sample.status} />
      </LayerCard.Secondary>
      <LayerCard.Primary className="flex flex-col gap-2">
        <span className="text-sm text-kumo-subtle">
          {sample.phrase?.text} · {words.style(sample.style)}
        </span>
        {sample.status === "PENDING" ? (
          <span className="text-pretty">{t("checking")}</span>
        ) : (
          <span className="text-pretty">
            {sample.heard ? t("heard", { heard: sample.heard }) : t("heardNothing")}
            {sample.reason ? ` · ${words.reason(sample.reason)}` : null}
          </span>
        )}
        <audio controls preload="none" src={mediaUrl(sample.audioLink)} className="h-10 w-full" aria-label={t("listen")} />
      </LayerCard.Primary>
    </LayerCard>
  );
}

/** Thu mẫu: give recording work on the boards and follow it; every sample is recorded through a board (KEHOACH 10.7). */
export default function RecordPage() {
  return (
    <Suspense>
      <Record />
    </Suspense>
  );
}
