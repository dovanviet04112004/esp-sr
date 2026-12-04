"use client";

import { Banner, Button, cn, LayerCard, Meter, Select } from "@cloudflare/kumo";
import { ArrowRightIcon, CheckCircleIcon, StopCircleIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import { Suspense, useState } from "react";

import { mediaUrl } from "@/components/captures/shared";
import { hasCamera } from "@/components/devices/device-cards";
import { BoardRecorder } from "@/components/recording/board-recorder";
import { Recorder } from "@/components/recording/recorder";
import {
  SampleStatusPill,
  useSampleWords,
  type PhraseRow,
  type SampleRow,
  type SessionDetail,
  type SessionRow,
  type SessionSlot,
  type SpeakerRow,
} from "@/components/samples/shared";
import { Failed } from "@/components/ui/failed";
import { useNotify } from "@/components/ui/notify";
import { PageHeader } from "@/components/ui/page";
import { StatePill } from "@/components/ui/pill";
import { SkeletonLine } from "@/components/ui/skeleton";
import { Link } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { useFault } from "@/lib/fault";
import { SAMPLE_KEYS, type DeviceRow, type Page } from "@/lib/socket";
import { useUrlState } from "@/lib/url-state";

const DEFAULTS = { session: "", speaker: "" };
// Every phrase, or the phone's microphone: a value of its own, so the Select shows it as chosen, not as a hint.
const ALL = "ALL";
const PHONE = "PHONE";
const KINDS = [ALL, "WAKE", "COMMAND"] as const;
// Phrases one session may ask, as the api bounds it.
const kPhrasesMax = 50;
const kOpenShown = 5;
// Boards a session may record through; a picker, so a page of them is enough (KEHOACH 10.7).
const kBoardsTake = 200;
const kPercent = 100;
// A slot holding a sample accepted, waiting for a person or still being checked takes no other.
const BUSY = new Set(["ACCEPTED", "REVIEW", "PENDING"]);

const slotKey = (slot: Pick<SessionSlot, "phraseId" | "style" | "take">) => `${slot.phraseId}|${slot.style}|${slot.take}`;

function Record() {
  const t = useTranslations("record");
  const [url, setUrl] = useUrlState(DEFAULTS);
  return (
    <>
      <PageHeader title={t("title")} description={url.session ? undefined : t("lead")} />
      {url.session ? (
        <Session id={url.session} onLeave={() => setUrl({ session: "" })} />
      ) : (
        <Start speakerId={url.speaker} onOpened={(id) => setUrl({ session: id, speaker: "" })} />
      )}
    </>
  );
}

/** Choose a speaker with a valid consent and the phrases, then open a session; or go back to one still open. */
function Start({ speakerId, onOpened }: { speakerId: string; onOpened: (id: string) => void }) {
  const t = useTranslations("record");
  const format = useFormatter();
  const faultOf = useFault();
  const words = useSampleWords();
  const [chosen, setChosen] = useState(speakerId);
  const [kind, setKind] = useState<(typeof KINDS)[number]>(ALL);
  const [source, setSource] = useState(PHONE);
  const speakers = useQuery({ queryKey: ["speakers", "list", "consent=VALID"], queryFn: () => api<Page<SpeakerRow>>("/speakers?consent=VALID&take=100") });
  const phrases = useQuery({
    queryKey: ["phrases", "list", "active=true"],
    queryFn: () => api<Page<PhraseRow>>(`/phrases?active=true&take=${kPhrasesMax}`),
  });
  const open = useQuery({ queryKey: SAMPLE_KEYS.sessions("open=true"), queryFn: () => api<Page<SessionRow>>(`/recording/sessions?open=true&take=${kOpenShown}`) });
  // Only a board with a camera has the card path a sample travels on (KEHOACH 3.19); online ones first.
  const boards = useQuery({
    queryKey: ["devices", "record-pick"],
    queryFn: async () =>
      (await api<Page<DeviceRow>>(`/devices?take=${kBoardsTake}`)).rows
        .filter((one) => one.status === "ACTIVE" && hasCamera(one))
        .sort((a, b) => Number(b.online) - Number(a.online) || (a.name ?? a.deviceId).localeCompare(b.name ?? b.deviceId)),
  });
  const picked = (phrases.data?.rows ?? []).filter((one) => kind === ALL || one.kind === kind);
  const speaker = chosen || speakers.data?.rows[0]?.id || "";
  const start = useMutation({
    mutationFn: () =>
      api<SessionDetail>("/recording/sessions", {
        method: "POST",
        json: { speakerId: speaker, phraseIds: picked.map((one) => one.id), ...(source !== PHONE ? { deviceId: source } : {}) },
      }),
    onSuccess: (session) => onOpened(session.id),
  });

  return (
    <div className="flex flex-col gap-6">
      <LayerCard>
        <LayerCard.Secondary>{t("newTitle")}</LayerCard.Secondary>
        <LayerCard.Primary className="flex flex-col gap-4">
          {speakers.isError || phrases.isError ? (
            <Failed onRetry={() => void Promise.all([speakers.refetch(), phrases.refetch()])} />
          ) : !speakers.data || !phrases.data ? (
            <SkeletonLine minWidth={40} maxWidth={80} />
          ) : speakers.data.rows.length === 0 ? (
            <p className="m-0 text-pretty text-kumo-subtle">
              {t("noSpeakers")}{" "}
              <Link href="/speakers" className="text-kumo-link hover:underline">
                {t("toSpeakers")}
              </Link>
            </p>
          ) : (
            <>
              <Select
                label={t("speaker")}
                value={speaker}
                onValueChange={(next) => setChosen(String(next ?? ""))}
                items={Object.fromEntries(speakers.data.rows.map((one) => [one.id, words.speaker(one)]))}
                className="w-full"
              />
              <Select
                label={t("phrases")}
                value={kind}
                onValueChange={(next) => setKind((next as (typeof KINDS)[number] | null) ?? ALL)}
                items={{ [ALL]: t("phrasesAll"), WAKE: t("phrasesWake"), COMMAND: t("phrasesCommand") }}
                className="w-full"
              />
              <p className="m-0 text-sm text-pretty text-kumo-subtle">
                {picked.length === 0 ? t("phrasesNone") : t("phrasesPicked", { count: picked.length, list: picked.slice(0, 4).map((one) => one.text).join(", ") })}
              </p>
              <Select
                label={t("source")}
                value={source}
                onValueChange={(next) => setSource(String(next ?? PHONE))}
                items={{
                  [PHONE]: t("sourcePhone"),
                  ...Object.fromEntries(
                    (boards.data ?? []).map((one) => [one.deviceId, t(one.online ? "sourceBoardOnline" : "sourceBoardOffline", { board: one.name ?? one.deviceId })]),
                  ),
                }}
                className="w-full"
              />
              <p className="m-0 text-sm text-pretty text-kumo-subtle">{source !== PHONE ? t("sourceBoardHint") : t("sourcePhoneHint")}</p>
              {start.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(start.error)} /> : null}
              <Button variant="primary" icon={ArrowRightIcon} className="self-start" loading={start.isPending} disabled={!speaker || picked.length === 0} onClick={() => start.mutate()}>
                {t("begin")}
              </Button>
            </>
          )}
        </LayerCard.Primary>
      </LayerCard>
      {open.data && open.data.rows.length > 0 ? (
        <LayerCard>
          <LayerCard.Secondary>{t("openTitle")}</LayerCard.Secondary>
          <LayerCard.Primary className="p-0">
            <ul className="m-0 flex list-none flex-col p-0">
              {open.data.rows.map((one) => (
                <li key={one.id} className="border-b border-kumo-hairline last:border-0">
                  <button type="button" className="flex min-h-11 w-full items-center justify-between gap-3 px-4 py-2 text-start hover:bg-kumo-tint" onClick={() => onOpened(one.id)}>
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate font-medium">{words.speaker(one.speaker)}</span>
                      <span className="text-sm text-kumo-subtle">{format.dateTime(new Date(one.openedAt), { dateStyle: "short", timeStyle: "short" })}</span>
                    </span>
                    <span className="shrink-0 text-sm tabular-nums">{t("progress", { done: one.done, total: one.total })}</span>
                  </button>
                </li>
              ))}
            </ul>
          </LayerCard.Primary>
        </LayerCard>
      ) : null}
    </div>
  );
}

/** One session on a phone (KEHOACH 10.7): the slot to read now, large, with Thu and Xong; the result of the last take
 *  as it comes back over the socket; every slot below, so a rejected one is read again. */
function Session({ id, onLeave }: { id: string; onLeave: () => void }) {
  const t = useTranslations("record");
  const words = useSampleWords();
  const notify = useNotify();
  const faultOf = useFault();
  const cache = useQueryClient();
  const [picked, setPicked] = useState<string | null>(null);
  const [lastId, setLastId] = useState<string | null>(null);
  const session = useQuery({ queryKey: SAMPLE_KEYS.session(id), queryFn: () => api<SessionDetail>(`/recording/sessions/${id}`) });
  const held = session.data;
  const open = held ? held.closedAt === null : false;
  const free = (held?.slots ?? []).filter((slot) => !slot.sample || !BUSY.has(slot.sample.status));
  const current = held?.slots.find((slot) => slotKey(slot) === picked && (!slot.sample || !BUSY.has(slot.sample.status))) ?? free[0] ?? null;
  const phraseOf = new Map((held?.phrases ?? []).map((one) => [one.id, one]));
  // A board's sample arrives over the socket, so its last take is the take the api says it recorded.
  const lastSampleId = held?.source === "BOARD" ? (held.boardTake?.state === "RECORDED" ? held.boardTake.sampleId : null) : lastId;
  const last = (held?.slots ?? []).map((slot) => slot.sample).find((sample) => sample?.id === lastSampleId) ?? null;

  const send = useMutation({
    mutationFn: ({ slot, wav }: { slot: SessionSlot; wav: Blob }) =>
      api<SampleRow>(`/recording/sessions/${id}/samples?phraseId=${slot.phraseId}&style=${slot.style}&take=${slot.take}`, { method: "POST", file: wav }),
    onSuccess: (sample) => {
      setLastId(sample.id);
      setPicked(null);
      void cache.invalidateQueries({ queryKey: SAMPLE_KEYS.session(id) });
    },
    onError: (fell: unknown) => notify.failed(fell),
  });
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

  const phrase = current ? phraseOf.get(current.phraseId) : undefined;
  const again = current?.sample?.status === "REJECTED" ? current.sample : null;
  const index = current ? held.slots.findIndex((slot) => slotKey(slot) === slotKey(current)) + 1 : held.total;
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
        {open ? (
          <Button variant="secondary" size="sm" icon={StopCircleIcon} loading={close.isPending} onClick={() => close.mutate()}>
            {t("close")}
          </Button>
        ) : (
          <Button variant="secondary" size="sm" onClick={onLeave}>
            {t("another")}
          </Button>
        )}
      </div>
      <Meter label={t("progressLabel")} value={held.total === 0 ? 0 : (held.done / held.total) * kPercent} customValue={t("progress", { done: held.done, total: held.total })} />
      {!open ? (
        <Banner variant="default" icon={<CheckCircleIcon weight="fill" />} title={held.done === held.total ? t("finished") : t("closed")} description={t("closedHint")} />
      ) : current && phrase ? (
        <LayerCard>
          <LayerCard.Secondary className="justify-between">
            <span>{t("slotOf", { at: index, total: held.slots.length })}</span>
            <span className="text-sm font-normal text-kumo-subtle">{held.takes > 1 ? t("take", { take: current.take, takes: held.takes }) : null}</span>
          </LayerCard.Secondary>
          <LayerCard.Primary className="flex flex-col items-center gap-5 py-8 text-center">
            <span className="text-sm font-medium text-kumo-subtle">{t(`kind_${phrase.kind}`)}</span>
            <p className="m-0 text-3xl font-semibold text-balance">{phrase.text}</p>
            <p className="m-0 text-lg text-pretty">{t(`prompt_${current.style}`)}</p>
            {again ? (
              <Banner variant="alert" icon={<WarningCircleIcon weight="fill" />} title={t("readAgain")} description={[words.reason(again.reason), again.heard ? t("heard", { heard: again.heard }) : null].filter(Boolean).join(" · ")} />
            ) : null}
            {held.device ? (
              <BoardRecorder sessionId={held.id} slot={current} device={held.device} take={held.boardTake} />
            ) : (
              <>
                <Recorder maxSeconds={held.maxSeconds} disabled={send.isPending} onTake={(wav) => send.mutate({ slot: current, wav })} />
                {send.isPending ? <span className="text-sm text-kumo-subtle">{t("sending")}</span> : null}
                {send.isError ? <span className="text-sm text-kumo-danger">{faultOf(send.error)}</span> : null}
              </>
            )}
          </LayerCard.Primary>
        </LayerCard>
      ) : (
        <Banner variant="default" icon={<CheckCircleIcon weight="fill" />} title={t("waiting")} description={t("waitingHint")} />
      )}
      {last ? <LastTake sample={last} /> : null}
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
                      <SlotChip key={slotKey(slot)} slot={slot} current={current !== null && slotKey(slot) === slotKey(current)} onPick={open ? () => setPicked(slotKey(slot)) : undefined} />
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

// A slot as a small button: its style and take, its state in colour, chosen to be read next when it is free.
function SlotChip({ slot, current, onPick }: { slot: SessionSlot; current: boolean; onPick?: () => void }) {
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
  const free = !status || !BUSY.has(status);
  return (
    <button
      type="button"
      disabled={!free || !onPick}
      onClick={onPick}
      title={status ? t(`slotState_${status}`) : t("slotFree")}
      className={cn("min-h-8 rounded-full border px-2.5 text-xs font-medium", tone, current && "ring-2 ring-kumo-brand", free && onPick ? "hover:bg-kumo-tint" : "cursor-default")}
    >
      {words.style(slot.style)}
      {slot.take > 1 ? ` ${slot.take}` : ""}
    </button>
  );
}

// The take just sent: checking, then its result, the words the machine heard, and a player to hear it back.
function LastTake({ sample }: { sample: SampleRow }) {
  const t = useTranslations("record");
  const words = useSampleWords();
  return (
    <LayerCard>
      <LayerCard.Secondary className="justify-between">
        <span>{t("lastTitle")}</span>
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

/** Thu mẫu: open a session for a speaker with a valid consent and read each phrase in each style (KEHOACH 10.7). */
export default function RecordPage() {
  return (
    <Suspense>
      <Record />
    </Suspense>
  );
}
