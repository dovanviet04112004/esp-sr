"use client";

import { Banner, Button, LayerCard, LayerDialog } from "@cloudflare/kumo";
import { ArrowCounterClockwiseIcon, CheckIcon, EarIcon, PauseIcon, PlayIcon, XIcon } from "@phosphor-icons/react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";

import { mediaUrl } from "@/components/captures/shared";
import { PlayerBar, RecordingPlayer } from "@/components/recording/player";
import { CueList } from "@/components/recording/subtitles";
import { DataTable, type Column } from "@/components/tables/data-table";
import { FilterBar, useSettled } from "@/components/ui/filter-bar";
import { useNotify } from "@/components/ui/notify";
import { Facts } from "@/components/ui/page";
import { api } from "@/lib/api";
import { SAMPLE_KEYS, type DeviceRow, type Page } from "@/lib/socket";
import { useUrlState } from "@/lib/url-state";

import { SAMPLE_STATUSES, SAMPLE_STYLES, sampleFileName, SampleStatusPill, useSampleWords, type SampleCounts, type SampleRow } from "./shared";

const kPage = 50;
const kPercent = 100;
// The state whose samples wait for a person's ear.
const WAITING = "REVIEW";
const DEFAULTS = { q: "", status: "", style: "", deviceId: "", speakerId: "", phraseId: "", sessionId: "" };
// The boards a sample may come from: a picker of the recording boards, one page of them.
const kBoardsShown = 200;

/** Accept or turn down samples; accepting one times it by its phrase on the server (KEHOACH 10.8). */
function useReview(onDone?: () => void) {
  const t = useTranslations("samples");
  const notify = useNotify();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: ({ ids, decision }: { ids: string[]; decision: "ACCEPT" | "REJECT" }) =>
      api<{ changed: number }>("/samples/review", { method: "POST", json: { ids, decision } }),
    onSuccess: (done, asked) => {
      notify.done(t(asked.decision === "ACCEPT" ? "accepted" : "rejected", { count: done.changed }));
      void cache.invalidateQueries({ queryKey: SAMPLE_KEYS.all });
      onDone?.();
    },
    onError: notify.failed,
  });
}

/** How far what was heard is from the phrase, as a share; more words than the phrase has count as all of it. */
function apart(cer: number): number {
  return Math.min(kPercent, Math.round(cer * kPercent));
}

/** Every sample, newest first; filtered to those waiting for a person, the first of them plays above the list. */
export function SampleList() {
  const t = useTranslations("samples");
  const format = useFormatter();
  const words = useSampleWords();
  const [url, setUrl] = useUrlState(DEFAULTS);
  const [typed, setTyped] = useState(url.q);
  const settled = useSettled(typed.trim());
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [open, setOpen] = useState<SampleRow | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const player = useRef<HTMLAudioElement | null>(null);
  const judge = useReview(() => setChosen(new Set()));

  useEffect(() => {
    if (settled !== url.q) {
      setUrl({ q: settled });
    }
  }, [settled, url.q, setUrl]);
  useEffect(() => () => player.current?.pause(), []);

  const facets = new URLSearchParams();
  for (const name of ["speakerId", "phraseId", "sessionId", "style", "deviceId"] as const) {
    if (url[name]) {
      facets.set(name, url[name]);
    }
  }
  if (url.q) {
    facets.set("search", url.q);
  }
  const review = url.status === WAITING;
  const filter = new URLSearchParams(facets);
  if (url.status) {
    filter.set("status", url.status);
  }
  const key = filter.toString();
  useEffect(() => setChosen(new Set()), [key]);

  const samples = useInfiniteQuery({
    queryKey: SAMPLE_KEYS.list(key),
    initialPageParam: 0,
    queryFn: ({ pageParam }) => {
      const query = new URLSearchParams(key);
      query.set("skip", String(pageParam));
      query.set("take", String(kPage));
      return api<Page<SampleRow>>(`/samples?${query.toString()}`);
    },
    getNextPageParam: (last, pages) => {
      const shown = pages.reduce((sum, one) => sum + one.rows.length, 0);
      return shown < last.total ? shown : undefined;
    },
  });
  const counts = useQuery({ queryKey: SAMPLE_KEYS.counts(facets.toString()), queryFn: () => api<SampleCounts>(`/samples/counts?${facets.toString()}`) });
  const rows = samples.data?.pages.flatMap((page) => page.rows);
  const first = samples.data?.pages[0];
  const tally = counts.data;
  const filtered = url.q !== "" || url.status !== "" || url.style !== "" || url.deviceId !== "" || url.speakerId !== "" || url.phraseId !== "" || url.sessionId !== "";
  const boards = useQuery({
    queryKey: ["devices", "recording-boards"],
    queryFn: async () => (await api<Page<DeviceRow>>(`/devices?recording=true&take=${kBoardsShown}`)).rows,
  });

  function play(row: SampleRow): void {
    player.current?.pause();
    if (playing === row.id) {
      setPlaying(null);
      return;
    }
    const audio = new Audio(mediaUrl(row.audioLink));
    audio.onended = () => setPlaying(null);
    player.current = audio;
    setPlaying(row.id);
    void audio.play();
  }

  const columns: Column<SampleRow>[] = [
    {
      id: "play",
      header: "",
      priority: 1,
      widthPx: 48,
      cell: (row) => (
        <Button
          variant="ghost"
          shape="square"
          size="sm"
          icon={playing === row.id ? PauseIcon : PlayIcon}
          aria-label={t("play")}
          onClick={(event) => {
            event.stopPropagation();
            play(row);
          }}
        />
      ),
    },
    {
      id: "sample",
      header: t("sample"),
      priority: 1,
      card: (row) => row.phrase?.text ?? "—",
      cell: (row) => (
        <span className="flex min-w-0 flex-col">
          <span className="truncate font-medium">{row.phrase?.text ?? "—"}</span>
          <span className="truncate text-sm text-kumo-subtle">{[row.speaker.name ?? row.speaker.code, words.style(row.style)].join(" · ")}</span>
        </span>
      ),
    },
    {
      id: "state",
      header: t("state"),
      priority: 1,
      cell: (row) => (
        <span className="flex flex-col items-start gap-1">
          <SampleStatusPill status={row.status} />
          {row.reason ? <span className="text-xs text-kumo-subtle max-md:hidden">{words.reason(row.reason)}</span> : null}
        </span>
      ),
    },
    {
      id: "heard",
      header: t("heard"),
      priority: 1,
      card: (row) => (row.reason ? words.reason(row.reason) : row.heard ? `“${row.heard}”` : ""),
      cell: (row) => (
        <span className="flex min-w-0 flex-col">
          <span className="truncate">{row.heard ? `“${row.heard}”` : "—"}</span>
          {row.heard && row.cer ? <span className="text-xs text-kumo-subtle tabular-nums">{t("cer", { cer: apart(row.cer) })}</span> : null}
        </span>
      ),
    },
    {
      id: "created",
      header: t("created"),
      priority: 3,
      cell: (row) => <span className="whitespace-nowrap tabular-nums">{format.dateTime(new Date(row.createdAt), { dateStyle: "short", timeStyle: "short" })}</span>,
    },
  ];

  const facetsNamed = [url.speakerId ? t("onlySpeaker") : null, url.phraseId ? t("onlyPhrase") : null, url.sessionId ? t("onlySession") : null].filter(Boolean);
  return (
    <>
      {review && rows ? <OneByOne rows={rows} /> : null}
      {!review && tally && tally.REVIEW > 0 ? (
        <Banner
          className="mb-4"
          icon={<EarIcon weight="fill" />}
          title={t("waiting", { count: tally.REVIEW })}
          description={t("waitingHint", { accept: Math.round(tally.acceptCer * kPercent), reject: Math.round(tally.rejectCer * kPercent) })}
          action={
            <Button variant="primary" size="sm" onClick={() => setUrl({ status: WAITING })}>
              {t("oneByOne")}
            </Button>
          }
        />
      ) : null}
      <FilterBar
        search={{ value: typed, onChange: setTyped, placeholder: t("searchHint") }}
        filters={[
          {
            key: "status",
            label: t("state"),
            value: url.status,
            onChange: (next: string) => setUrl({ status: next }),
            items: { "": t("statusAll"), ...Object.fromEntries(SAMPLE_STATUSES.map((one) => [one, t(`status_${one}`)])) },
            counts: tally ? { "": tally.all, ...Object.fromEntries(SAMPLE_STATUSES.map((one) => [one, tally[one]])) } : undefined,
          },
          {
            key: "style",
            label: t("style"),
            value: url.style,
            onChange: (next: string) => setUrl({ style: next }),
            items: { "": t("styleAll"), ...Object.fromEntries(SAMPLE_STYLES.map((one) => [one, words.style(one)])) },
          },
          {
            key: "board",
            label: t("board"),
            value: url.deviceId,
            onChange: (next: string) => setUrl({ deviceId: next }),
            items: { "": t("boardAll"), ...Object.fromEntries((boards.data ?? []).map((one) => [one.deviceId, one.name ?? one.deviceId])) },
            searchable: true,
          },
        ]}
      />
      {facetsNamed.length > 0 ? (
        <p className="m-0 flex flex-wrap items-center gap-2 text-sm text-kumo-subtle">
          {facetsNamed.join(" · ")}
          <Button variant="ghost" size="sm" onClick={() => setUrl({ speakerId: "", phraseId: "", sessionId: "" })}>
            {t("clearFacets")}
          </Button>
        </p>
      ) : null}
      <DataTable
        id="samples"
        columns={columns}
        rows={rows}
        keyOf={(row) => row.id}
        pending={samples.isPending}
        failed={samples.isError}
        onRetry={() => void samples.refetch()}
        empty={review ? t("reviewEmpty") : filtered ? t("noMatch") : t("empty")}
        emptyHint={review ? t("reviewEmptyHint") : filtered ? t("noMatchHint") : t("emptyHint")}
        cardLead="sample"
        cardStart="play"
        cardTrailing="state"
        onRowClick={(row) => setOpen(row)}
        selectable
        chosen={chosen}
        onChosenChange={setChosen}
        bulk={(picked) => {
          const ids = picked.filter((row) => row.status !== "PENDING").map((row) => row.id);
          return (
            <>
              <Button variant="primary" icon={CheckIcon} loading={judge.isPending && judge.variables?.decision === "ACCEPT"} disabled={ids.length === 0} onClick={() => judge.mutate({ ids, decision: "ACCEPT" })}>
                {t("acceptMany", { count: ids.length })}
              </Button>
              <Button variant="secondary-destructive" icon={XIcon} loading={judge.isPending && judge.variables?.decision === "REJECT"} disabled={ids.length === 0} onClick={() => judge.mutate({ ids, decision: "REJECT" })}>
                {t("rejectMany", { count: ids.length })}
              </Button>
            </>
          );
        }}
        paging={
          first
            ? {
                shown: rows?.length ?? 0,
                total: first.total,
                exact: first.totalIsExact,
                onMore: samples.hasNextPage ? () => void samples.fetchNextPage() : undefined,
                loading: samples.isFetchingNextPage,
              }
            : undefined
        }
      />
      {open ? <SampleDialog sample={open} onClose={() => setOpen(null)} /> : null}
    </>
  );
}

/** Nghe lần lượt: the first waiting sample plays by itself, N accepts, B turns it down, space plays it again, and the next
 *  one comes up without a click more (KEHOACH 10.8). Decisions here are quiet: the queue moving is the answer. */
function OneByOne({ rows }: { rows: SampleRow[] }) {
  const t = useTranslations("samples");
  const words = useSampleWords();
  const notify = useNotify();
  const cache = useQueryClient();
  const [decided, setDecided] = useState<ReadonlySet<string>>(new Set());
  const audio = useRef<HTMLAudioElement | null>(null);
  const queue = rows.filter((one) => one.status === WAITING && !decided.has(one.id));
  const current = queue[0];
  const judge = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: "ACCEPT" | "REJECT" }) =>
      api<{ changed: number }>("/samples/review", { method: "POST", json: { ids: [id], decision } }),
    onSuccess: () => void cache.invalidateQueries({ queryKey: SAMPLE_KEYS.all }),
    onError: (error, asked) => {
      setDecided((held) => new Set([...held].filter((id) => id !== asked.id)));
      notify.failed(error);
    },
  });
  const play = () => {
    if (!audio.current) {
      return;
    }
    audio.current.currentTime = 0;
    void audio.current.play().catch(() => undefined);
  };
  const decide = (decision: "ACCEPT" | "REJECT") => {
    if (!current) {
      return;
    }
    setDecided((held) => new Set(held).add(current.id));
    judge.mutate({ id: current.id, decision });
  };

  useEffect(() => {
    if (!current) {
      return undefined;
    }
    const next = new Audio(mediaUrl(current.audioLink));
    audio.current = next;
    // A browser may hold the first sound back until the page is pressed once; the buttons play it then.
    void next.play().catch(() => undefined);
    return () => next.pause();
  }, [current?.id, current?.audioLink]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const typing = event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement;
      if (typing || event.altKey || event.ctrlKey || event.metaKey || !current) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key === "n" || key === "b" || key === " ") {
        event.preventDefault();
        if (key === " ") {
          play();
        } else {
          decide(key === "n" ? "ACCEPT" : "REJECT");
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (!current) {
    return null;
  }
  return (
    <LayerCard className="mb-4">
      <LayerCard.Secondary className="justify-between">
        <span>{t("oneByOne")}</span>
        <span className="tabular-nums">{t("oneByOneLeft", { count: queue.length })}</span>
      </LayerCard.Secondary>
      <LayerCard.Primary className="flex flex-col items-center gap-3 py-6 text-center">
        <span className="text-sm text-kumo-subtle">{[words.speaker(current.speaker), words.style(current.style)].join(" · ")}</span>
        <span className="text-2xl font-semibold text-balance">“{current.phrase?.text ?? "—"}”</span>
        <span className="text-pretty">
          {current.heard ? t("oneByOneHeard", { heard: current.heard }) : t("heardNothing")}
          {current.cer ? <span className="text-kumo-subtle tabular-nums"> · {t("cer", { cer: apart(current.cer) })}</span> : null}
        </span>
        <div className="grid w-full max-w-sm grid-cols-2 gap-2 max-sm:*:w-full max-sm:*:justify-center sm:flex sm:justify-center">
          <Button variant="secondary" icon={ArrowCounterClockwiseIcon} className="max-sm:col-span-2" onClick={play}>
            {t("oneByOneAgain")}
            <kbd className="ms-1 text-xs text-kumo-subtle pointer-coarse:hidden">{t("keySpace")}</kbd>
          </Button>
          <Button variant="secondary-destructive" icon={XIcon} onClick={() => decide("REJECT")}>
            {t("reject")}
            <kbd className="ms-1 text-xs pointer-coarse:hidden">B</kbd>
          </Button>
          <Button variant="primary" icon={CheckIcon} onClick={() => decide("ACCEPT")}>
            {t("accept")}
            <kbd className="ms-1 text-xs pointer-coarse:hidden">N</kbd>
          </Button>
        </div>
      </LayerCard.Primary>
    </LayerCard>
  );
}

// One sample opened from the list: its words as subtitles over the player, its facts, and the two decisions.
function SampleDialog({ sample, onClose }: { sample: SampleRow; onClose: () => void }) {
  const t = useTranslations("samples");
  const player = useTranslations("player");
  const common = useTranslations("common");
  const format = useFormatter();
  const words = useSampleWords();
  const judge = useReview(onClose);
  return (
    <LayerDialog.Root open onOpenChange={(open) => (open ? null : onClose())}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{sample.phrase?.text ?? t("sample")}</LayerDialog.Title>
        <LayerDialog.Description>{[words.speaker(sample.speaker), words.style(sample.style)].join(" · ")}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            <RecordingPlayer src={mediaUrl(sample.audioLink)} transcript={sample.transcript} lengthMs={sample.durationMs} fileName={sampleFileName(sample)}>
              <PlayerBar label={t("play")} />
              {sample.transcript?.segments.length ? <CueList note={player(`source_${sample.transcript.source}`)} /> : null}
            </RecordingPlayer>
            <Facts
              rows={[
                [t("state"), <SampleStatusPill key="s" status={sample.status} />],
                ...(sample.reason ? ([[t("reason"), words.reason(sample.reason)]] as [string, string][]) : []),
                [t("heard"), sample.heard || t("heardNothing")],
                [t("cerLabel"), sample.cer === null ? "—" : t("percent", { value: apart(sample.cer) })],
                [t("length"), t("seconds", { seconds: format.number(sample.durationMs / 1000, { maximumFractionDigits: 1 }) })],
                [t("created"), format.dateTime(new Date(sample.createdAt), "medium")],
                ...(sample.reviewedBy ? ([[t("reviewedBy"), sample.reviewedBy]] as [string, string][]) : []),
              ]}
            />
            {sample.status === WAITING ? (
              <Button
                variant="secondary-destructive"
                icon={XIcon}
                className="self-start"
                loading={judge.isPending && judge.variables?.decision === "REJECT"}
                onClick={() => judge.mutate({ ids: [sample.id], decision: "REJECT" })}
              >
                {t("reject")}
              </Button>
            ) : null}
          </div>
        </LayerDialog.Body>
        {sample.status === "PENDING" ? null : (
          <LayerDialog.Actions dismissLabel={common("close")}>
            {sample.status === "ACCEPTED" ? (
              <LayerDialog.Actions.Primary variant="destructive" loading={judge.isPending} onClick={() => judge.mutate({ ids: [sample.id], decision: "REJECT" })}>
                {t("reject")}
              </LayerDialog.Actions.Primary>
            ) : (
              <LayerDialog.Actions.Primary loading={judge.isPending && judge.variables?.decision === "ACCEPT"} onClick={() => judge.mutate({ ids: [sample.id], decision: "ACCEPT" })}>
                {t("accept")}
              </LayerDialog.Actions.Primary>
            )}
          </LayerDialog.Actions>
        )}
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}
