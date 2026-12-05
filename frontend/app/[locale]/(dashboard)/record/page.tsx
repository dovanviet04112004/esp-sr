"use client";

import { Banner, Button, cn, LayerCard, Meter } from "@cloudflare/kumo";
import { CheckCircleIcon, CpuIcon, MicrophoneIcon, StopCircleIcon, XIcon } from "@phosphor-icons/react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import { Suspense, useState } from "react";

import { mediaUrl } from "@/components/captures/shared";
import { useCrumb } from "@/components/nav/breadcrumb";
import {
  SampleStatusPill,
  useSampleWords,
  useVoice,
  type SampleCounts,
  type SampleRow,
  type SessionDetail,
  type SessionSlot,
  type WorkDetail,
  type WorkRow,
} from "@/components/samples/shared";
import { CloseWork, useWorkSize } from "@/components/speakers/board-work";
import { DataTable, type Column, type RowAction } from "@/components/tables/data-table";
import { Failed } from "@/components/ui/failed";
import { useNotify } from "@/components/ui/notify";
import { AsideCard, PageHeader, PageLayout } from "@/components/ui/page";
import { StatePill } from "@/components/ui/pill";
import { SkeletonLine } from "@/components/ui/skeleton";
import { Link, useRouter } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { SAMPLE_KEYS, type Page } from "@/lib/socket";
import { useUrlState } from "@/lib/url-state";

const DEFAULTS = { work: "", session: "" };
const kPage = 50;
const kPercent = 100;

const slotKey = (slot: Pick<SessionSlot, "phraseId" | "style" | "take">) => `${slot.phraseId}|${slot.style}|${slot.take}`;
const percentOf = (done: number, total: number) => (total === 0 ? 0 : Math.round((done / total) * kPercent));

function Record() {
  const t = useTranslations("record");
  const router = useRouter();
  const [url, setUrl] = useUrlState(DEFAULTS);
  const inside = url.session !== "" || url.work !== "";
  return (
    <>
      <PageHeader
        title={t("title")}
        description={inside ? undefined : t("lead")}
        actions={
          inside ? undefined : (
            <Button variant="primary" icon={MicrophoneIcon} onClick={() => router.push("/record/give")}>
              {t("give")}
            </Button>
          )
        }
      />
      {url.session ? (
        <Session id={url.session} onLeave={() => setUrl({ session: "" })} />
      ) : url.work ? (
        <OneWork id={url.work} onLeave={() => setUrl({ work: "" })} onPerson={(session) => setUrl({ session })} />
      ) : (
        <OpenWork onOpen={(work) => setUrl({ work })} />
      )}
    </>
  );
}

/** The work open on boards, one row a board, newest first: what each person reads, who signed up, how far they all are. */
function OpenWork({ onOpen }: { onOpen: (id: string) => void }) {
  const t = useTranslations("record");
  const format = useFormatter();
  const size = useWorkSize();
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
  const first = works.data?.pages[0];
  const columns: Column<WorkRow>[] = [
    {
      id: "board",
      header: t("colBoard"),
      priority: 1,
      card: (row) => row.device.name ?? row.device.deviceId,
      cell: (row) => (
        <span className="flex min-w-0 flex-col">
          <span className="truncate font-medium">{row.device.name ?? row.device.deviceId}</span>
          <span className="truncate font-mono text-sm text-kumo-subtle">{row.device.deviceId}</span>
        </span>
      ),
    },
    {
      id: "online",
      header: t("colOnline"),
      priority: 2,
      cell: (row) => <StatePill tone={row.device.online ? "good" : "idle"}>{row.device.online ? t("boardOnline") : t("boardGone")}</StatePill>,
    },
    { id: "work", header: t("colWork"), priority: 2, cell: (row) => <span className="whitespace-nowrap">{size(row)}</span> },
    { id: "people", header: t("colPeople"), priority: 1, numeric: true, cell: (row) => t("peopleCount", { count: row.people }) },
    {
      id: "progress",
      header: t("colProgress"),
      priority: 1,
      numeric: true,
      cell: (row) => <span className="whitespace-nowrap tabular-nums">{t("progressPercent", { percent: percentOf(row.done, row.total), done: row.done, total: row.total })}</span>,
    },
    {
      id: "given",
      header: t("colGiven"),
      priority: 3,
      cell: (row) => <span className="whitespace-nowrap">{format.dateTime(new Date(row.openedAt), { dateStyle: "short", timeStyle: "short" })}</span>,
    },
  ];
  const actionsOf = (row: WorkRow): RowAction[] => [{ key: "close", label: t("closeWork"), icon: XIcon, onSelect: () => setClosing(row) }];
  return (
    <PageLayout aside={<HowToRecord />}>
      <DataTable
        id="works"
        columns={columns}
        rows={rows}
        keyOf={(row) => row.id}
        pending={works.isPending}
        failed={works.isError}
        onRetry={() => void works.refetch()}
        empty={t("openNone")}
        emptyHint={t("openNoneHint")}
        cardLead="board"
        cardTrailing="progress"
        onRowClick={(row) => onOpen(row.id)}
        rowActions={actionsOf}
        paging={
          first
            ? {
                shown: rows?.length ?? 0,
                total: first.total,
                exact: true,
                onMore: works.hasNextPage ? () => void works.fetchNextPage() : undefined,
                loading: works.isFetchingNextPage,
              }
            : undefined
        }
      />
      <CloseWork work={closing} onClose={() => setClosing(null)} />
    </PageLayout>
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

/** One board's work: what each person reads, and everyone who signed up on the board with how far they are. */
function OneWork({ id, onLeave, onPerson }: { id: string; onLeave: () => void; onPerson: (session: string) => void }) {
  const t = useTranslations("record");
  const format = useFormatter();
  const words = useSampleWords();
  const voice = useVoice();
  const size = useWorkSize();
  const [closing, setClosing] = useState<WorkRow | null>(null);
  const work = useQuery({ queryKey: SAMPLE_KEYS.work(id), queryFn: () => api<WorkDetail>(`/recording/work/${id}`) });
  const held = work.data;
  useCrumb(held ? (held.device.name ?? held.device.deviceId) : undefined);
  if (work.isError) {
    return <Failed onRetry={() => void work.refetch()} />;
  }
  if (!held) {
    return <SkeletonLine minWidth={40} maxWidth={80} />;
  }
  const open = held.closedAt === null;
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="flex min-w-0 flex-col">
          <Link href={`/devices/${held.device.deviceId}`} className="font-medium text-kumo-link hover:underline">
            {held.device.name ?? held.device.deviceId}
          </Link>
          <span className="text-sm text-kumo-subtle">
            {size(held)} · {t("givenAt", { at: format.dateTime(new Date(held.openedAt), { dateStyle: "short", timeStyle: "short" }) })}
            {held.openedBy ? ` · ${held.openedBy}` : null}
          </span>
        </span>
        <span className="flex gap-2">
          {open ? (
            <Button variant="secondary" size="sm" icon={XIcon} onClick={() => setClosing(held)}>
              {t("closeWork")}
            </Button>
          ) : null}
          <Button variant="secondary" size="sm" onClick={onLeave}>
            {t("back")}
          </Button>
        </span>
      </div>
      <Meter label={t("progressLabel")} value={percentOf(held.done, held.total)} customValue={t("progress", { done: held.done, total: held.total })} />
      <LayerCard>
        <LayerCard.Secondary>{t("peopleTitle", { count: held.recorders.length })}</LayerCard.Secondary>
        <LayerCard.Primary className="p-0">
          {held.recorders.length === 0 ? (
            <p className="m-0 p-4 text-pretty text-kumo-subtle">{t("peopleNone")}</p>
          ) : (
            <ul className="m-0 flex list-none flex-col p-0">
              {held.recorders.map((one) => (
                <li key={one.sessionId} className="border-b border-kumo-hairline last:border-0">
                  <button type="button" className="flex min-h-11 w-full items-center justify-between gap-3 px-4 py-2 text-start hover:bg-kumo-tint" onClick={() => onPerson(one.sessionId)}>
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate font-medium">{words.speaker(one.speaker)}</span>
                      <span className="truncate text-sm text-kumo-subtle">
                        {[voice(one.speaker) || null, one.open ? (one.nextStyle ? t("atStyle", { style: words.style(one.nextStyle) }) : t("allDone")) : t("partClosed")]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-2">
                      {one.consent !== "VALID" ? <StatePill tone="bad">{t("consentMissing")}</StatePill> : null}
                      <span className="text-sm tabular-nums">{t("progress", { done: one.done, total: one.total })}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </LayerCard.Primary>
      </LayerCard>
      <Banner variant="default" icon={<CpuIcon weight="fill" />} title={t("atBoard")} description={t("atBoardHint")} />
      <CloseWork work={closing} onClose={() => setClosing(null)} />
    </div>
  );
}

/** One person's work on a board: its progress, and every slot with the sample it holds and how that sample was judged. */
function Session({ id, onLeave }: { id: string; onLeave: () => void }) {
  const t = useTranslations("record");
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

  if (session.isError) {
    return <Failed onRetry={() => void session.refetch()} />;
  }
  if (!held) {
    return <SkeletonLine minWidth={40} maxWidth={80} />;
  }

  const picked = held.slots.find((slot) => slotKey(slot) === shown)?.sample ?? null;
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="flex min-w-0 flex-col">
          <span className="font-medium">{words.speaker(held.speaker)}</span>
          {held.device ? (
            <span className="flex flex-wrap items-center gap-2 text-sm text-kumo-subtle">
              {t("throughBoard", { board: held.device.name ?? held.device.deviceId })}
              <StatePill tone={held.device.online ? "good" : "idle"}>{held.device.online ? t("boardOnline") : t("boardGone")}</StatePill>
            </span>
          ) : null}
        </span>
        <span className="flex gap-2">
          {open ? (
            <Button variant="secondary" size="sm" icon={StopCircleIcon} loading={close.isPending} onClick={() => close.mutate()}>
              {t("close")}
            </Button>
          ) : null}
          <Button variant="secondary" size="sm" onClick={onLeave}>
            {t("back")}
          </Button>
        </span>
      </div>
      <Meter label={t("progressLabel")} value={held.total === 0 ? 0 : (held.done / held.total) * kPercent} customValue={t("progress", { done: held.done, total: held.total })} />
      {open ? (
        <Banner variant="default" icon={<CpuIcon weight="fill" />} title={t("atBoard")} description={t("atBoardHint")} />
      ) : (
        <Banner variant="default" icon={<CheckCircleIcon weight="fill" />} title={held.done === held.total ? t("finished") : t("closed")} description={t("closedHint")} />
      )}
      {picked ? <SlotSample sample={picked} /> : null}
      <LayerCard>
        <LayerCard.Secondary>{t("slotsTitle")}</LayerCard.Secondary>
        <LayerCard.Primary className="p-0">
          <ul className="m-0 flex list-none flex-col p-0">
            {held.phrases.map((one) => (
              <li key={one.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-kumo-hairline px-4 py-2 last:border-0">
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
        </LayerCard.Primary>
      </LayerCard>
    </div>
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
