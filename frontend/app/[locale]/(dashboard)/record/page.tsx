"use client";

import { Banner, Button, cn, LayerCard, Meter } from "@cloudflare/kumo";
import { CheckCircleIcon, CpuIcon, MicrophoneIcon, StopCircleIcon } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import { Suspense, useState } from "react";

import { mediaUrl } from "@/components/captures/shared";
import { SampleStatusPill, useSampleWords, type SampleRow, type SessionDetail, type SessionRow, type SessionSlot } from "@/components/samples/shared";
import { AssignToBoard } from "@/components/speakers/assign-dialog";
import { Failed } from "@/components/ui/failed";
import { useNotify } from "@/components/ui/notify";
import { PageHeader } from "@/components/ui/page";
import { StatePill } from "@/components/ui/pill";
import { SkeletonLine } from "@/components/ui/skeleton";
import { api } from "@/lib/api";
import { SAMPLE_KEYS, type Page } from "@/lib/socket";
import { useUrlState } from "@/lib/url-state";

const DEFAULTS = { session: "" };
// Open work on every board: a few people at a time, so one page holds it.
const kOpenShown = 50;
const kPercent = 100;

const slotKey = (slot: Pick<SessionSlot, "phraseId" | "style" | "take">) => `${slot.phraseId}|${slot.style}|${slot.take}`;

function Record() {
  const t = useTranslations("record");
  const [url, setUrl] = useUrlState(DEFAULTS);
  const [giving, setGiving] = useState(false);
  return (
    <>
      <PageHeader
        title={t("title")}
        description={url.session ? undefined : t("lead")}
        actions={
          url.session ? undefined : (
            <Button variant="primary" icon={MicrophoneIcon} onClick={() => setGiving(true)}>
              {t("give")}
            </Button>
          )
        }
      />
      {url.session ? <Session id={url.session} onLeave={() => setUrl({ session: "" })} /> : <OpenWork onOpen={(id) => setUrl({ session: id })} />}
      {giving ? <AssignToBoard onClose={() => setGiving(false)} /> : null}
    </>
  );
}

/** The work open on every board, newest first: who, on which board, how far (KEHOACH 10.7). */
function OpenWork({ onOpen }: { onOpen: (id: string) => void }) {
  const t = useTranslations("record");
  const format = useFormatter();
  const words = useSampleWords();
  const open = useQuery({
    queryKey: SAMPLE_KEYS.sessions("source=BOARD&open=true"),
    queryFn: () => api<Page<SessionRow>>(`/recording/sessions?source=BOARD&open=true&take=${kOpenShown}`),
  });
  const rows = open.data?.rows ?? [];
  return (
    <LayerCard>
      <LayerCard.Secondary>{open.data ? t("openCount", { count: open.data.total }) : t("openTitle")}</LayerCard.Secondary>
      <LayerCard.Primary className="p-0">
        {open.isError ? (
          <div className="p-4">
            <Failed onRetry={() => void open.refetch()} />
          </div>
        ) : !open.data ? (
          <div className="p-4">
            <SkeletonLine minWidth={40} maxWidth={80} />
          </div>
        ) : rows.length === 0 ? (
          <p className="m-0 p-4 text-pretty text-kumo-subtle">{t("openNone")}</p>
        ) : (
          <ul className="m-0 flex list-none flex-col p-0">
            {rows.map((one) => (
              <li key={one.id} className="border-b border-kumo-hairline last:border-0">
                <button type="button" className="flex min-h-11 w-full items-center justify-between gap-3 px-4 py-2 text-start hover:bg-kumo-tint" onClick={() => onOpen(one.id)}>
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate font-medium">{words.speaker(one.speaker)}</span>
                    <span className="truncate text-sm text-kumo-subtle">
                      {t("onBoard", { board: one.device?.name ?? one.device?.deviceId ?? "" })} ·{" "}
                      {format.dateTime(new Date(one.openedAt), { dateStyle: "short", timeStyle: "short" })}
                    </span>
                  </span>
                  <span className="shrink-0 text-sm tabular-nums">{t("progress", { done: one.done, total: one.total })}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </LayerCard.Primary>
    </LayerCard>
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
