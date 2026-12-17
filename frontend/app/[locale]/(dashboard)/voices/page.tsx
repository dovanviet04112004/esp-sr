"use client";

import { Banner } from "@cloudflare/kumo";
import { ArrowCounterClockwiseIcon, ArrowsClockwiseIcon, PencilSimpleIcon, SpeakerHighIcon } from "@phosphor-icons/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { Suspense, useEffect, useMemo, useState } from "react";

import { ACTIVITY_KEYS, useActivities, useReplies, useSharedLines, type ActivitySlot, type SpokenLine, type VoiceStanding } from "@/components/activities/shared";
import { Reword, useReason, VoicePill, VoicePlay, type LineUse } from "@/components/activities/voice-state";
import { SpeechHead } from "@/components/nav/section-head";
import { DataTable, type Column, type RowAction } from "@/components/tables/data-table";
import { Failed } from "@/components/ui/failed";
import { FilterBar, useSettled } from "@/components/ui/filter-bar";
import { useNotify } from "@/components/ui/notify";
import { api } from "@/lib/api";
import { fold } from "@/lib/format";
import { useUrlState } from "@/lib/url-state";

const DEFAULTS = { q: "", place: "", state: "" };
const SHARED = "shared";
const STATES = ["FAILED", "WAITING", "READY"] as const;
type LineState = (typeof STATES)[number];
const ORDER: Record<LineState, number> = { FAILED: 0, WAITING: 1, READY: 2 };

/** A line boards speak, once however many places say it, with every place that does. */
interface Line {
  text: string;
  voice: VoiceStanding;
  uses: (LineUse & { placeKey: string })[];
}

const stateOf = (line: Line): LineState => (line.voice.state === "READY" || line.voice.state === "FAILED" ? line.voice.state : "WAITING");

/** Every line boards speak, gathered by its words from the shared lines, the kinds of work and the replies of the sets. */
function useLines(): { lines: Line[] | undefined; places: [string, string][]; failed: unknown; retry: () => void } {
  const t = useTranslations("voices");
  const activities = useActivities();
  const shared = useSharedLines();
  const replies = useReplies();
  const gathered = useMemo(() => {
    if (!activities.data || !shared.data || !replies.data) {
      return undefined;
    }
    const lines = new Map<string, Line>();
    const places = new Map<string, string>();
    const put = (placeKey: string, place: string, key: string, label: string, line: SpokenLine | null, own: boolean, save: LineUse["save"]) => {
      places.set(placeKey, place);
      if (line) {
        const held = lines.get(line.text) ?? { text: line.text, voice: line.voice, uses: [] };
        held.uses.push({ key: `${placeKey}/${key}`, placeKey, place, label, own, save });
        lines.set(line.text, held);
      }
    };
    shared.data.forEach((line) =>
      put(SHARED, t("shared"), line.key, t(`line_${line.key}`), line, line.text !== line.original, (text) =>
        api("/activities/lines", { method: "PUT", json: { lines: [{ key: line.key, text }] } }),
      ),
    );
    for (const one of activities.data.rows) {
      const [placeKey, place] = [`work:${one.id}`, t("placeWork", { name: one.name })];
      const word = (slot: ActivitySlot, action?: number) => (text: string | null) =>
        api(`/activities/${one.id}/line`, { method: "PUT", json: { slot, text, ...(action === undefined ? {} : { action }) } });
      put(placeKey, place, "open", t("slot_OPEN"), one.open, one.sayOpen !== null, word("OPEN"));
      one.actions.forEach((action, at) => {
        put(placeKey, place, `ask${at}`, t(action.kind === "NOTE" ? "slot_NOTE" : "slot_ASK"), action.ask, action.sayAsk !== null, word("ASK", at));
        put(placeKey, place, `missing${at}`, t("slot_MISSING"), action.missing, action.sayMissing !== null, word("MISSING", at));
      });
      put(placeKey, place, "done", t("slot_DONE"), one.done, one.sayDone !== null, word("DONE"));
    }
    for (const set of replies.data) {
      set.lines.forEach((line) =>
        put(`set:${set.id}`, t("placeSet", { name: set.name }), line.commandId, t("replyTo", { command: line.command }), line, line.own, (text) =>
          api(`/command-sets/${set.id}/reply`, { method: "PUT", json: { commandId: line.commandId, text } }),
        ),
      );
    }
    const rows = [...lines.values()].sort((a, b) => ORDER[stateOf(a)] - ORDER[stateOf(b)]);
    return { lines: rows, places: [...places] };
  }, [activities.data, shared.data, replies.data, t]);
  const held = [activities, shared, replies];
  return {
    lines: gathered?.lines,
    places: gathered?.places ?? [],
    failed: held.find((one) => one.isError)?.error,
    retry: () => held.forEach((one) => void one.refetch()),
  };
}

function Voices() {
  const t = useTranslations("voices");
  const cache = useQueryClient();
  const notify = useNotify();
  const reason = useReason();
  const voice = useActivities().data?.voice;
  const { lines, places, failed, retry } = useLines();
  const [url, setUrl] = useUrlState(DEFAULTS);
  const [typed, setTyped] = useState(url.q);
  const settled = useSettled(typed.trim());
  const [wording, setWording] = useState<Line | null>(null);

  useEffect(() => {
    if (settled !== url.q) {
      setUrl({ q: settled });
    }
  }, [settled, url.q, setUrl]);

  const reread = () => {
    void cache.invalidateQueries({ queryKey: ACTIVITY_KEYS.all });
    void cache.invalidateQueries({ queryKey: ["command-sets"] });
  };
  const again = useMutation({
    mutationFn: (id: string) => api<VoiceStanding>(`/voices/${id}/again`, { method: "POST" }),
    onSuccess: () => {
      reread();
      notify.done(t("againDone"), t("againHint"));
    },
    onError: notify.failed,
  });
  const back = useMutation({
    mutationFn: async (line: Line) => {
      for (const one of line.uses.filter((use) => use.own)) {
        await one.save(null);
      }
    },
    onSettled: reread,
    onSuccess: () => notify.done(t("backDone")),
    onError: notify.failed,
  });

  // Every line is on the page already: the sets and the kinds of work bound how many there are.
  const matching = (lines ?? []).filter((line) => fold(`${line.text} ${line.uses.map((one) => one.label).join(" ")}`).includes(fold(url.q)));
  const inPlace = (line: Line, place: string) => place === "" || line.uses.some((one) => one.placeKey === place);
  const inState = (line: Line, state: string) => state === "" || stateOf(line) === state;
  const rows = matching.filter((line) => inPlace(line, url.place) && inState(line, url.state));
  const tally = (pick: (line: Line) => boolean) => matching.filter(pick).length;

  const columns: Column<Line>[] = [
    { id: "play", header: "", priority: 1, widthPx: 52, cell: (line) => <VoicePlay voice={line.voice} text={line.text} /> },
    {
      id: "text",
      header: t("words"),
      priority: 1,
      card: (line) => line.text,
      cell: (line) => (
        <span className="flex min-w-0 flex-col">
          <span className="text-pretty">{line.text}</span>
          {line.voice.state === "FAILED" ? <span className="text-sm text-pretty text-kumo-danger">{reason(line.voice.error ?? "")}</span> : null}
        </span>
      ),
    },
    {
      id: "when",
      header: t("when"),
      priority: 2,
      card: (line) => [...new Set(line.uses.map((one) => one.label))].join(", "),
      cell: (line) => <span className="text-kumo-subtle">{[...new Set(line.uses.map((one) => one.label))].join(", ")}</span>,
    },
    {
      id: "place",
      header: t("place"),
      priority: 1,
      card: (line) => [...new Set(line.uses.map((one) => one.place))].join(", "),
      cell: (line) => <span className="text-kumo-subtle">{[...new Set(line.uses.map((one) => one.place))].join(", ")}</span>,
    },
    { id: "state", header: t("state"), priority: 1, numeric: true, cell: (line) => <VoicePill voice={line.voice} /> },
  ];
  const actionsOf = (line: Line): RowAction[] => [
    { key: "word", label: t("reword"), icon: PencilSimpleIcon, onSelect: () => setWording(line) },
    ...(line.voice.id && stateOf(line) !== "WAITING" ? [{ key: "again", label: t("again"), icon: ArrowsClockwiseIcon, onSelect: () => again.mutate(line.voice.id ?? "") }] : []),
    ...(line.uses.some((one) => one.own) ? [{ key: "back", label: t("back"), icon: ArrowCounterClockwiseIcon, onSelect: () => back.mutate(line) }] : []),
  ];

  return (
    <>
      <SpeechHead lead={t("lead")} />
      {failed ? (
        <Failed onRetry={retry} error={failed} />
      ) : (
        <>
          {voice && voice.waiting > 0 ? (
            <Banner
              className="mb-4"
              variant={voice.on ? "default" : "alert"}
              icon={<SpeakerHighIcon weight="fill" />}
              title={t(voice.on ? "makingTitle" : "offTitle", { count: voice.waiting })}
              description={t(voice.on ? "makingHint" : "offHint")}
            />
          ) : null}
          <FilterBar
            search={{ value: typed, onChange: setTyped, placeholder: t("searchHint") }}
            filters={[
              {
                key: "place",
                label: t("place"),
                value: url.place,
                onChange: (next) => setUrl({ place: next }),
                items: { "": t("placeAll"), ...Object.fromEntries(places) },
                counts: { "": tally((line) => inState(line, url.state)), ...Object.fromEntries(places.map(([key]) => [key, tally((line) => inPlace(line, key) && inState(line, url.state))])) },
              },
              {
                key: "state",
                label: t("state"),
                value: url.state,
                onChange: (next) => setUrl({ state: next }),
                items: { "": t("stateAll"), ...Object.fromEntries(STATES.map((one) => [one, t(`filter_${one}`)])) },
                counts: { "": tally((line) => inPlace(line, url.place)), ...Object.fromEntries(STATES.map((one) => [one, tally((line) => inPlace(line, url.place) && inState(line, one))])) },
              },
            ]}
          />
          <DataTable
            id="voices"
            columns={columns}
            rows={lines && rows}
            keyOf={(line) => line.text}
            pending={!lines}
            empty={t("noMatch")}
            emptyHint={t("noMatchHint")}
            cardLead="text"
            cardStart="play"
            cardTrailing="state"
            rowActions={actionsOf}
          />
        </>
      )}
      {wording ? <Reword text={wording.text} uses={wording.uses} onClose={() => setWording(null)} /> : null}
    </>
  );
}

/** Giọng: every line boards speak in one list, heard in place, worded anew, read again or given back its first words
 *  (KEHOACH 10.12, 10.17). */
export default function VoicesPage() {
  return (
    <Suspense>
      <Voices />
    </Suspense>
  );
}
