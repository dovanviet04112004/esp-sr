"use client";

import { Button, cn, LayerCard } from "@cloudflare/kumo";
import { MicrophoneIcon, PencilSimpleIcon, PlusIcon, TrashIcon } from "@phosphor-icons/react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { Suspense, useEffect, useState } from "react";

import { RecordingHead } from "@/components/nav/section-head";
import { PassagesCard } from "@/components/samples/passages";
import { PhraseDialog, type PhraseTask } from "@/components/samples/phrase-dialog";
import { handPhrases } from "@/components/samples/phrase-picker";
import { PHRASE_KEYS, type PhraseCounts, type PhraseRow } from "@/components/samples/shared";
import { BatchButton } from "@/components/tables/batch";
import { DataTable, type Column } from "@/components/tables/data-table";
import { FilterBar, useSettled } from "@/components/ui/filter-bar";
import { StatePill } from "@/components/ui/pill";
import { SkeletonLine } from "@/components/ui/skeleton";
import { useRouter } from "@/i18n/navigation";
import { api } from "@/lib/api";
import type { Page } from "@/lib/socket";
import { useUrlState } from "@/lib/url-state";

const kPage = 50;
// Wake words are few by nature and each has some tens of look-alikes, so one page of the api holds them all.
const kWakesShown = 200;
// The setId that asks for commands no set has any more.
const NO_SET = "none";
const DEFAULTS = { q: "", set: "", sort: "" };

/** The wake words, each with its look-alikes inside its own block: a wake learns to refuse the look-alikes of the word it
 *  learns, so a word without any says so (KEHOACH 10.7). */
function WakeWords({ onTask }: { onTask: (task: PhraseTask) => void }) {
  const t = useTranslations("phrases");
  const wakes = useQuery({ queryKey: [...PHRASE_KEYS.all, "wakes"], queryFn: () => api<Page<PhraseRow>>(`/phrases?kind=WAKE&take=${kWakesShown}`) });
  return (
    <LayerCard>
      <LayerCard.Secondary className="justify-between">
        <span>{t("wakeTitle")}</span>
        <Button variant="ghost" size="sm" icon={PlusIcon} onClick={() => onTask({ add: "WAKE" })}>
          {t("addWake")}
        </Button>
      </LayerCard.Secondary>
      <LayerCard.Primary>
        {!wakes.data ? (
          <SkeletonLine minWidth={30} maxWidth={60} />
        ) : wakes.data.rows.length === 0 ? (
          <p className="m-0 text-kumo-subtle">{t("wakeNone")}</p>
        ) : (
          <ul className="m-0 flex list-none flex-col divide-y divide-kumo-hairline p-0">
            {wakes.data.rows.map((wake) => (
              <Wake key={wake.id} wake={wake} onTask={onTask} />
            ))}
          </ul>
        )}
      </LayerCard.Primary>
    </LayerCard>
  );
}

function Wake({ wake, onTask }: { wake: PhraseRow; onTask: (task: PhraseTask) => void }) {
  const t = useTranslations("phrases");
  const near = useQuery({
    queryKey: [...PHRASE_KEYS.all, "near", wake.id],
    queryFn: () => api<Page<PhraseRow>>(`/phrases?kind=WAKE_NEAR&wakeId=${wake.id}&take=${kWakesShown}`),
  });
  const rows = near.data?.rows ?? [];
  return (
    <li className="flex flex-col gap-3 py-4 first:pt-1 last:pb-1">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className={cn("text-lg font-semibold", !wake.active && "text-kumo-subtle line-through")}>{wake.text}</span>
        {wake.active ? null : <StatePill>{t("off")}</StatePill>}
        <span className="text-sm text-kumo-subtle tabular-nums">{t("accepted", { count: wake.accepted })}</span>
        <Button variant="ghost" size="sm" icon={PencilSimpleIcon} className="ms-auto" onClick={() => onTask({ edit: wake })}>
          {t("edit")}
        </Button>
      </div>
      <div className="flex flex-col gap-2">
        <span className={cn("text-sm text-pretty", near.data && rows.length === 0 ? "text-kumo-warning" : "text-kumo-subtle")}>
          {near.data && rows.length === 0 ? t("nearNone") : t("nearLead", { count: wake.near })}
        </span>
        <div className="flex flex-wrap gap-2">
          {rows.map((one) => (
            <button
              key={one.id}
              type="button"
              onClick={() => onTask({ edit: one })}
              className={cn(
                "inline-flex min-h-8 items-center rounded-full bg-kumo-tint px-3 text-sm hover:bg-kumo-fill pointer-coarse:min-h-11",
                !one.active && "text-kumo-subtle line-through",
              )}
            >
              {one.text}
            </button>
          ))}
          <Button variant="secondary" size="sm" icon={PlusIcon} className="rounded-full" onClick={() => onTask({ add: "WAKE_NEAR", wake })}>
            {t("addNear")}
          </Button>
        </div>
      </div>
    </li>
  );
}

/** The commands of every set, those short of samples first; ticked ones go to Giao thu as they are (KEHOACH 10.7). */
function Commands() {
  const t = useTranslations("phrases");
  const router = useRouter();
  const [url, setUrl] = useUrlState(DEFAULTS);
  const [typed, setTyped] = useState(url.q);
  const settled = useSettled(typed.trim());
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    if (settled !== url.q) {
      setUrl({ q: settled });
    }
  }, [settled, url.q, setUrl]);

  const asked = { search: url.q, setId: url.set, sort: url.sort || "fewest" };
  const key = new URLSearchParams([["kind", "COMMAND"], ...Object.entries(asked).filter(([, value]) => value !== "")]).toString();
  const phrases = useInfiniteQuery({
    queryKey: PHRASE_KEYS.list(key),
    initialPageParam: 0,
    queryFn: ({ pageParam }) => api<Page<PhraseRow>>(`/phrases?${key}&skip=${pageParam}&take=${kPage}`),
    getNextPageParam: (last, pages) => {
      const shown = pages.reduce((sum, one) => sum + one.rows.length, 0);
      return shown < last.total ? shown : undefined;
    },
  });
  const counts = useQuery({ queryKey: PHRASE_KEYS.counts, queryFn: () => api<PhraseCounts>("/phrases/counts") });
  const rows = phrases.data?.pages.flatMap((page) => page.rows);
  const first = phrases.data?.pages[0];
  const tally = counts.data;
  const filtered = url.q !== "" || url.set !== "";
  useEffect(() => setChosen(new Set()), [key]);

  const columns: Column<PhraseRow>[] = [
    { id: "text", header: t("text"), priority: 1, card: (row) => row.text, cell: (row) => <span className="font-medium">{row.text}</span> },
    {
      id: "sets",
      header: t("sets"),
      priority: 1,
      card: (row) => row.sets.map((one) => one.name).join(", ") || t("setNone"),
      cell: (row) => <span className="text-kumo-subtle">{row.sets.map((one) => one.name).join(", ") || t("setNone")}</span>,
    },
    {
      id: "samples",
      header: t("samples"),
      priority: 1,
      numeric: true,
      cell: (row) => (
        <span className="flex flex-col items-end">
          <span>{t("acceptedShort", { count: row.accepted })}</span>
          {row.samples > row.accepted ? <span className="text-sm text-kumo-subtle">{t("recorded", { count: row.samples })}</span> : null}
        </span>
      ),
    },
  ];
  return (
    <section className="flex flex-col">
      <h2 className="m-0 mb-3 text-lg font-semibold">{t("commandsTitle")}</h2>
      <FilterBar
        search={{ value: typed, onChange: setTyped, placeholder: t("searchHint") }}
        filters={[
          {
            key: "set",
            label: t("sets"),
            value: url.set,
            onChange: (next) => setUrl({ set: next }),
            items: { "": t("setsAll"), ...Object.fromEntries((tally?.sets ?? []).map((one) => [one.id, one.name])), [NO_SET]: t("setNone") },
            counts: tally ? { "": tally.commands + tally.unused, ...Object.fromEntries(tally.sets.map((one) => [one.id, one.count])), [NO_SET]: tally.unused } : undefined,
          },
          {
            key: "sort",
            label: t("order"),
            value: url.sort,
            onChange: (next) => setUrl({ sort: next }),
            items: { "": t("orderFewest"), text: t("orderText") },
          },
        ]}
      />
      <DataTable
        id="phrases"
        columns={columns}
        rows={rows}
        keyOf={(row) => row.id}
        pending={phrases.isPending}
        failed={phrases.isError}
        onRetry={() => void phrases.refetch()}
        empty={filtered ? t("noMatch") : t("empty")}
        emptyHint={filtered ? t("noMatchHint") : t("emptyHint")}
        cardLead="text"
        cardTrailing="samples"
        rowHref={(row) => `/samples?phraseId=${row.id}`}
        selectable
        chosen={chosen}
        onChosenChange={setChosen}
        bulk={(picked) => {
          const spare = picked.filter((row) => row.sets.length === 0 && row.samples === 0).map((row) => row.id);
          return (
            <>
              <Button
                variant="primary"
                icon={MicrophoneIcon}
                onClick={() => {
                  handPhrases(picked);
                  router.push("/record/give");
                }}
              >
                {t("giveMany", { count: picked.length })}
              </Button>
              {spare.length > 0 ? (
                <BatchButton
                  path="/phrases/delete-many"
                  desk
                  ids={spare}
                  variant="secondary-destructive"
                  icon={TrashIcon}
                  label={t("removeMany", { count: spare.length })}
                  confirm={{ title: t("removeManyTitle", { count: spare.length }), warn: t("removeManyWarn"), action: t("removeMany", { count: spare.length }) }}
                  invalidate={[PHRASE_KEYS.all]}
                  said={(count) => t("removedMany", { count })}
                  onDone={() => setChosen(new Set())}
                />
              ) : null}
            </>
          );
        }}
        paging={
          first
            ? {
                shown: rows?.length ?? 0,
                total: first.total,
                exact: first.totalIsExact,
                onMore: phrases.hasNextPage ? () => void phrases.fetchNextPage() : undefined,
                loading: phrases.isFetchingNextPage,
              }
            : undefined
        }
      />
    </section>
  );
}

function Phrases() {
  const t = useTranslations("phrases");
  const [task, setTask] = useState<PhraseTask | null>(null);
  return (
    <>
      <RecordingHead lead={t("lead")} />
      <div className="flex flex-col gap-8">
        <WakeWords onTask={setTask} />
        <PassagesCard />
        <Commands />
      </div>
      {task ? <PhraseDialog task={task} onClose={() => setTask(null)} /> : null}
    </>
  );
}

/** Câu cần thu: the wake words and their look-alikes, kept here by hand, the passages read to enrol a voice, and every
 *  command of the sets, which come and go with the sets (KEHOACH 10.7, 10.12, 10.18). */
export default function PhrasesPage() {
  return (
    <Suspense>
      <Phrases />
    </Suspense>
  );
}
