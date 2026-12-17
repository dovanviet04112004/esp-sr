"use client";

import { Banner, Button, Checkbox, cn, LayerCard, LayerDialog, Meter } from "@cloudflare/kumo";
import { CaretDownIcon, CaretRightIcon, CheckCircleIcon, StopCircleIcon, XIcon } from "@phosphor-icons/react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import { Suspense, useEffect, useState } from "react";

import { mediaUrl } from "@/components/captures/shared";
import { RecordingHead } from "@/components/nav/section-head";
import { PlayerBar, RecordingPlayer } from "@/components/recording/player";
import {
  sampleFileName,
  SampleStatusPill,
  useSampleWords,
  useVoice,
  type SampleRow,
  type SessionDetail,
  type SessionSlot,
  type Verdicts,
  type WorkDetail,
  type WorkRow,
} from "@/components/samples/shared";
import { CloseWork, useWorkSize } from "@/components/speakers/board-work";
import { SpeakerDialog } from "@/components/speakers/speaker-panel";
import { BatchButton } from "@/components/tables/batch";
import { Failed } from "@/components/ui/failed";
import { FilterBar, useSettled } from "@/components/ui/filter-bar";
import { useNotify } from "@/components/ui/notify";
import { StatePill } from "@/components/ui/pill";
import { SkeletonLine } from "@/components/ui/skeleton";
import { Link } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { SAMPLE_KEYS, type Page } from "@/lib/socket";
import { useUrlState } from "@/lib/url-state";

const DEFAULTS = { session: "", person: "" };
const kPage = 50;
const kPercent = 100;
// Up to this many boards every card lies open, its people in sight.
const kShownOpen = 3;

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

/** "Đạt 120 · Thu lại 8 · Chờ nghe 5": what the check made of the samples, the counts that are there. */
function useVerdictLine() {
  const t = useTranslations("record");
  return (verdicts: Verdicts) =>
    [
      verdicts.accepted > 0 ? t("verdictAccepted", { count: verdicts.accepted }) : null,
      verdicts.rejected > 0 ? t("verdictRejected", { count: verdicts.rejected }) : null,
      verdicts.review > 0 ? t("verdictReview", { count: verdicts.review }) : null,
      verdicts.checking > 0 ? t("verdictChecking", { count: verdicts.checking }) : null,
    ]
      .filter(Boolean)
      .join(" · ");
}

/** The work open on boards, a card each with everyone on it, newest first; past a few they fold to their first line. Cards
 *  ticked together close at once (KEHOACH 10.7, 10.12). */
function OpenWork({ onPerson }: { onPerson: (session: string) => void }) {
  const t = useTranslations("record");
  const common = useTranslations("common");
  const [url, setUrl] = useUrlState({ q: "" });
  const [typed, setTyped] = useState(url.q);
  const settled = useSettled(typed.trim());
  const [closing, setClosing] = useState<WorkRow | null>(null);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    if (settled !== url.q) {
      setUrl({ q: settled });
    }
  }, [settled, url.q, setUrl]);

  const filter = url.q ? `open=true&search=${encodeURIComponent(url.q)}` : "open=true";
  const works = useInfiniteQuery({
    queryKey: SAMPLE_KEYS.works(filter),
    initialPageParam: 0,
    queryFn: ({ pageParam }) => api<Page<WorkRow>>(`/recording/work?${filter}&skip=${pageParam}&take=${kPage}`),
    getNextPageParam: (last, pages) => {
      const shown = pages.reduce((sum, one) => sum + one.rows.length, 0);
      return shown < last.total ? shown : undefined;
    },
  });
  const rows = works.data?.pages.flatMap((page) => page.rows);
  const total = works.data?.pages[0]?.total ?? 0;
  const many = total > kShownOpen || url.q !== "";
  const picked = (rows ?? []).filter((one) => chosen.has(one.id)).map((one) => one.id);
  const toggle = (id: string) =>
    setChosen((was) => {
      const next = new Set(was);
      if (!next.delete(id)) {
        next.add(id);
      }
      return next;
    });
  if (works.isError) {
    return <Failed onRetry={() => void works.refetch()} />;
  }
  if (!rows) {
    return (
      <LayerCard className="flex flex-col gap-4 p-4">
        {Array.from({ length: 3 }, (_, at) => (
          <SkeletonLine key={at} minWidth={40} maxWidth={90} />
        ))}
      </LayerCard>
    );
  }
  if (rows.length === 0 && !url.q) {
    return <HowToRecord />;
  }
  return (
    <div className="flex flex-col gap-4">
      {many ? <FilterBar search={{ value: typed, onChange: setTyped, placeholder: t("searchHint") }} /> : null}
      {picked.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg bg-kumo-tint px-3 py-2">
          <span className="font-medium tabular-nums">{common("chosen", { count: picked.length })}</span>
          {picked.length < rows.length ? (
            <Button variant="ghost" size="sm" onClick={() => setChosen(new Set(rows.map((one) => one.id)))}>
              {common("chooseAll")}
            </Button>
          ) : null}
          <Button variant="ghost" size="sm" onClick={() => setChosen(new Set())}>
            {common("unchoose")}
          </Button>
          <BatchButton
            path="/recording/work/close-many"
            ids={picked}
            variant="secondary-destructive"
            icon={XIcon}
            label={t("closeMany", { count: picked.length })}
            confirm={{ title: t("closeManyTitle", { count: picked.length }), warn: t("closeManyWarn"), action: t("closeMany", { count: picked.length }) }}
            invalidate={[SAMPLE_KEYS.all]}
            said={(count) => t("closedMany", { count })}
            onDone={() => setChosen(new Set())}
          />
        </div>
      ) : null}
      {rows.length === 0 ? (
        <LayerCard className="flex flex-col gap-1 p-4">
          <span className="font-medium">{t("openNoMatch")}</span>
          <span className="text-sm text-pretty text-kumo-subtle">{t("openNoMatchHint")}</span>
        </LayerCard>
      ) : (
        rows.map((one) => (
          <WorkCard
            key={one.id}
            work={one}
            folds={many}
            chosen={many ? chosen.has(one.id) : undefined}
            onChoose={() => toggle(one.id)}
            onPerson={onPerson}
            onClose={() => setClosing(one)}
          />
        ))
      )}
      {works.hasNextPage ? (
        <Button variant="ghost" size="sm" className="self-start" loading={works.isFetchingNextPage} onClick={() => void works.fetchNextPage()}>
          {t("more", { shown: rows.length, total })}
        </Button>
      ) : null}
      <CloseWork work={closing} onClose={() => setClosing(null)} />
    </div>
  );
}

// One board's work: how far it is, then everyone on it with their own share of it.
function WorkCard({
  work,
  folds,
  chosen,
  onChoose,
  onPerson,
  onClose,
}: {
  work: WorkRow;
  folds: boolean;
  chosen: boolean | undefined;
  onChoose: () => void;
  onPerson: (session: string) => void;
  onClose: () => void;
}) {
  const t = useTranslations("record");
  const common = useTranslations("common");
  const format = useFormatter();
  const words = useSampleWords();
  const voice = useVoice();
  const size = useWorkSize();
  const verdictLine = useVerdictLine();
  const [opened, setOpened] = useState(false);
  const open = !folds || opened;
  const detail = useQuery({ queryKey: SAMPLE_KEYS.work(work.id), enabled: open, queryFn: () => api<WorkDetail>(`/recording/work/${work.id}`) });
  const givenAt = format.dateTime(new Date(work.openedAt), { dateStyle: "short", timeStyle: "short" });
  return (
    <LayerCard className={cn("flex flex-col gap-3 p-4", chosen && "ring-2 ring-kumo-brand")}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {chosen === undefined ? null : <Checkbox checked={chosen} onCheckedChange={onChoose} aria-label={common("chooseRow")} />}
        <span className="flex min-w-0 flex-1 basis-60 flex-col">
          <span className="flex min-w-0 items-center gap-2">
            <Link href={`/devices/${work.device.deviceId}`} className="truncate font-medium hover:underline">
              {work.device.name ?? work.device.deviceId}
            </Link>
            <StatePill tone={work.device.online ? "good" : "idle"}>{work.device.online ? t("boardOnline") : t("boardGone")}</StatePill>
          </span>
          <span className="text-sm text-pretty text-kumo-subtle">
            {[size(work), work.openedBy ? t("givenBy", { at: givenAt, name: work.openedBy }) : t("givenAt", { at: givenAt })].join(" · ")}
          </span>
        </span>
        {work.people > 0 ? (
          <span className="w-full sm:w-64">
            <Meter label={t("progressLabel")} value={percentOf(work.done, work.total)} customValue={t("progress", { done: work.done, total: work.total })} />
          </span>
        ) : null}
        <Button variant="ghost" size="sm" icon={XIcon} className="max-sm:-ms-2" onClick={onClose}>
          {t("closeWork")}
        </Button>
        {folds ? (
          <Button
            variant="ghost"
            size="sm"
            shape="square"
            icon={<CaretDownIcon className={cn("transition-transform", opened && "rotate-180")} />}
            aria-label={t(opened ? "fold" : "unfold")}
            aria-expanded={opened}
            onClick={() => setOpened(!opened)}
          />
        ) : null}
      </div>
      {!open ? null : detail.isError ? (
        <Failed onRetry={() => void detail.refetch()} />
      ) : !detail.data ? (
        <SkeletonLine minWidth={40} maxWidth={80} />
      ) : detail.data.recorders.length === 0 ? (
        <p className="m-0 rounded-lg bg-kumo-tint px-3 py-2.5 text-sm text-pretty">{t("peopleNone")}</p>
      ) : (
        <ul className="m-0 flex list-none flex-col divide-y divide-kumo-hairline rounded-lg border border-kumo-hairline p-0">
          {detail.data.recorders.map((one) => (
            <li key={one.sessionId}>
              <button type="button" className="flex min-h-14 w-full items-center gap-3 px-3 py-2 text-start hover:bg-kumo-tint" onClick={() => onPerson(one.sessionId)}>
                <span className="flex min-w-0 flex-1 flex-col gap-x-3 gap-y-1 sm:flex-row sm:items-center">
                  <span className="flex min-w-0 flex-col sm:flex-1">
                    <span className="truncate font-medium">{one.speaker.name ?? one.speaker.code}</span>
                    <span className="truncate text-sm text-kumo-subtle">
                      {[voice(one.speaker) || null, one.open ? (one.nextStyle ? t("atStyle", { style: words.style(one.nextStyle) }) : t("allDone")) : t("partClosed")]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </span>
                  {one.consent !== "VALID" ? (
                    <span className="shrink-0">
                      <StatePill tone="bad">{t("consentMissing")}</StatePill>
                    </span>
                  ) : null}
                  <span className="flex flex-wrap gap-x-2 text-sm tabular-nums sm:shrink-0 sm:flex-col sm:items-end">
                    <span className="font-medium">{t("progress", { done: one.done, total: one.total })}</span>
                    <span className="text-kumo-subtle">{verdictLine(one.verdicts)}</span>
                  </span>
                </span>
                <CaretRightIcon size={16} className="shrink-0 text-kumo-subtle" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
    </LayerCard>
  );
}

/** With no work open the page says how recording goes, one step after another. */
function HowToRecord() {
  const t = useTranslations("record");
  return (
    <LayerCard className="flex flex-col gap-4 p-6">
      <h2 className="m-0 text-lg font-semibold">{t("openNone")}</h2>
      <ol className="m-0 grid list-none gap-4 p-0 md:grid-cols-3">
        {(["how1", "how2", "how3"] as const).map((key, at) => (
          <li key={key} className="flex items-start gap-3 text-pretty">
            <span className="grid size-6 shrink-0 place-items-center rounded-full bg-kumo-tint text-sm font-semibold tabular-nums">{at + 1}</span>
            {t(key)}
          </li>
        ))}
      </ol>
    </LayerCard>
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
        <RecordingPlayer src={mediaUrl(sample.audioLink)} transcript={null} lengthMs={sample.durationMs} fileName={sampleFileName(sample)} keys={false}>
          <PlayerBar label={t("listen")} />
        </RecordingPlayer>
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
