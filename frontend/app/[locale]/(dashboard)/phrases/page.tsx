"use client";

import { Banner, Button, Input, LayerCard, LayerDialog, Select, Textarea } from "@cloudflare/kumo";
import { DownloadSimpleIcon, PencilSimpleIcon, PlusIcon, PowerIcon, TrashIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import { Suspense, useEffect, useState } from "react";

import { useCommandSets } from "@/components/commands/send-set";
import type { PhraseKind, PhraseRow } from "@/components/samples/shared";
import { BATCH_MAX, BatchButton } from "@/components/tables/batch";
import { DataTable, type Column, type RowAction } from "@/components/tables/data-table";
import { FilterBar, useSettled } from "@/components/ui/filter-bar";
import { shownInline, useNotify } from "@/components/ui/notify";
import { AsideCard, PageHeader, PageLayout } from "@/components/ui/page";
import { StatePill } from "@/components/ui/pill";
import { api } from "@/lib/api";
import { useFault } from "@/lib/fault";
import type { Page } from "@/lib/socket";
import { useUrlState } from "@/lib/url-state";

const kPage = 50;
const DEFAULTS = { q: "", kind: "", active: "", sort: "", wake: "" };
const kNearShown = 24;
const PHRASE_KEYS = { all: ["phrases"] as const, list: (filter: string) => ["phrases", "list", filter] as const, counts: ["phrases", "counts"] as const };

type Counts = Record<"all" | PhraseKind | "active" | "inactive", number>;

function PhrasesList() {
  const t = useTranslations("phrases");
  const format = useFormatter();
  const cache = useQueryClient();
  const notify = useNotify();
  const [url, setUrl] = useUrlState(DEFAULTS);
  const [typed, setTyped] = useState(url.q);
  const settled = useSettled(typed.trim());
  const [editing, setEditing] = useState<PhraseRow | Draft | null>(null);
  const [removing, setRemoving] = useState<PhraseRow | null>(null);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    if (settled !== url.q) {
      setUrl({ q: settled });
    }
  }, [settled, url.q, setUrl]);

  const filter = new URLSearchParams();
  if (url.q) {
    filter.set("search", url.q);
  }
  if (url.kind) {
    filter.set("kind", url.kind);
  }
  if (url.active) {
    filter.set("active", url.active);
  }
  if (url.sort) {
    filter.set("sort", url.sort);
  }
  if (url.wake) {
    filter.set("wakeId", url.wake);
  }
  const key = filter.toString();
  const phrases = useInfiniteQuery({
    queryKey: PHRASE_KEYS.list(key),
    initialPageParam: 0,
    queryFn: ({ pageParam }) => {
      const query = new URLSearchParams(key);
      query.set("skip", String(pageParam));
      query.set("take", String(kPage));
      return api<Page<PhraseRow>>(`/phrases?${query.toString()}`);
    },
    getNextPageParam: (last, pages) => {
      const shown = pages.reduce((sum, one) => sum + one.rows.length, 0);
      return shown < last.total ? shown : undefined;
    },
  });
  const counts = useQuery({ queryKey: PHRASE_KEYS.counts, queryFn: () => api<Counts>("/phrases/counts") });
  const rows = phrases.data?.pages.flatMap((page) => page.rows);
  const first = phrases.data?.pages[0];
  const tally = counts.data;
  const filtered = url.q !== "" || url.kind !== "" || url.active !== "" || url.wake !== "";
  const wakes = useWakes();
  const reread = () => void cache.invalidateQueries({ queryKey: PHRASE_KEYS.all });

  const toggle = useMutation({
    mutationFn: (row: PhraseRow) => api<PhraseRow>(`/phrases/${row.id}`, { method: "PATCH", json: { active: !row.active } }),
    onSuccess: (row) => {
      notify.done(row.active ? t("turnedOn", { text: row.text }) : t("turnedOff", { text: row.text }));
      reread();
    },
    onError: notify.failed,
  });

  const columns: Column<PhraseRow>[] = [
    {
      id: "text",
      header: t("text"),
      priority: 1,
      card: (row) => row.text,
      cell: (row) => (
        <span className="flex min-w-0 flex-col">
          <span className={row.active ? "truncate font-medium" : "truncate font-medium text-kumo-subtle line-through"}>{row.text}</span>
          {row.commandId ? <span className="truncate font-mono text-sm text-kumo-subtle">{row.commandId}</span> : null}
          {row.wake ? <span className="truncate text-sm text-kumo-subtle">{t("nearOf", { wake: row.wake.text })}</span> : null}
        </span>
      ),
    },
    {
      id: "kind",
      header: t("kind"),
      priority: 1,
      cell: (row) => (
        <span className="flex flex-wrap items-center gap-1.5">
          <StatePill tone={row.kind === "COMMAND" ? "idle" : "waiting"}>{t(`kind_${row.kind}`)}</StatePill>
          {row.active ? null : <StatePill>{t("off")}</StatePill>}
        </span>
      ),
    },
    {
      id: "samples",
      header: t("samples"),
      priority: 2,
      numeric: true,
      cell: (row) => <span className="whitespace-nowrap tabular-nums">{t("samplesOf", { accepted: row.accepted, total: row.samples })}</span>,
    },
    { id: "created", header: t("created"), priority: 3, cell: (row) => <span className="whitespace-nowrap">{format.dateTime(new Date(row.createdAt), { dateStyle: "short" })}</span> },
  ];

  const actionsOf = (row: PhraseRow): RowAction[] => [
    { key: "edit", label: t("edit"), icon: PencilSimpleIcon, onSelect: () => setEditing(row) },
    { key: "toggle", label: row.active ? t("turnOff") : t("turnOn"), icon: PowerIcon, onSelect: () => toggle.mutate(row) },
    ...(row.samples === 0 ? [{ key: "remove", label: t("remove"), icon: TrashIcon, onSelect: () => setRemoving(row) }] : []),
  ];

  return (
    <>
      <PageHeader
        title={t("title")}
        description={t("lead")}
        actions={
          <Button variant="primary" icon={PlusIcon} onClick={() => setEditing({ kind: "COMMAND" })}>
            {t("add")}
          </Button>
        }
      />
      <PageLayout aside={<ImportCard onDone={reread} />}>
        <WakeWords wakes={wakes.data?.rows} onAdd={(draft) => setEditing(draft)} onPick={(row) => setEditing(row)} onAll={(wake) => setUrl({ wake, kind: "WAKE_NEAR" })} />
        <FilterBar
          search={{ value: typed, onChange: setTyped, placeholder: t("searchHint") }}
          filters={[
            {
              key: "kind",
              label: t("kind"),
              value: url.kind,
              onChange: (next) => setUrl({ kind: next }),
              items: { "": t("kindAll"), WAKE: t("kind_WAKE"), WAKE_NEAR: t("kind_WAKE_NEAR"), COMMAND: t("kind_COMMAND") },
              counts: tally ? { "": tally.all, WAKE: tally.WAKE, WAKE_NEAR: tally.WAKE_NEAR, COMMAND: tally.COMMAND } : undefined,
            },
            {
              key: "active",
              label: t("use"),
              value: url.active,
              onChange: (next) => setUrl({ active: next }),
              items: { "": t("useAll"), true: t("useOn"), false: t("useOff") },
              counts: tally ? { "": tally.all, true: tally.active, false: tally.inactive } : undefined,
            },
            {
              key: "wake",
              label: t("wakeFilter"),
              value: url.wake,
              onChange: (next) => setUrl({ wake: next }),
              items: { "": t("wakeAll"), ...Object.fromEntries((wakes.data?.rows ?? []).map((one) => [one.id, one.text])) },
            },
            {
              key: "sort",
              label: t("order"),
              value: url.sort,
              onChange: (next) => setUrl({ sort: next }),
              items: { "": t("orderText"), fewest: t("orderFewest") },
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
          cardTrailing="kind"
          onRowClick={(row) => setEditing(row)}
          rowActions={actionsOf}
          selectable
          chosen={chosen}
          onChosenChange={setChosen}
          bulk={(picked) => {
            const off = picked.filter((row) => !row.active).map((row) => row.id);
            const on = picked.filter((row) => row.active).map((row) => row.id);
            const bare = picked.filter((row) => row.samples === 0).map((row) => row.id);
            const done = () => setChosen(new Set());
            return (
              <>
                {off.length > 0 ? (
                  <BatchButton
                    path="/phrases/state-many"
                    ids={off}
                    extra={{ active: true }}
                    icon={PowerIcon}
                    label={t("turnOnMany", { count: off.length })}
                    invalidate={[PHRASE_KEYS.all]}
                    said={(count) => t("turnedOnMany", { count })}
                    onDone={done}
                  />
                ) : null}
                {on.length > 0 ? (
                  <BatchButton
                    path="/phrases/state-many"
                    ids={on}
                    extra={{ active: false }}
                    icon={PowerIcon}
                    label={t("turnOffMany", { count: on.length })}
                    invalidate={[PHRASE_KEYS.all]}
                    said={(count) => t("turnedOffMany", { count })}
                    onDone={done}
                  />
                ) : null}
                {bare.length > 0 ? (
                  <BatchButton
                    path="/phrases/delete-many"
                    desk
                    ids={bare}
                    variant="secondary-destructive"
                    icon={TrashIcon}
                    label={t("removeMany", { count: bare.length })}
                    confirm={{
                      title: t("removeManyTitle", { count: bare.length }),
                      warn: t("removeManyWarn", { kept: picked.length - bare.length }),
                      action: t("removeMany", { count: bare.length }),
                    }}
                    invalidate={[PHRASE_KEYS.all]}
                    said={(count) => t("removedMany", { count })}
                    onDone={done}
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
      </PageLayout>
      {editing ? (
        <EditPhrase
          phrase={"id" in editing ? editing : null}
          draft={"id" in editing ? null : editing}
          wakes={wakes.data?.rows ?? []}
          onClose={() => setEditing(null)}
          onDone={reread}
        />
      ) : null}
      {removing ? <RemovePhrase phrase={removing} onClose={() => setRemoving(null)} onDone={reread} /> : null}
    </>
  );
}

/** A new phrase's kind, and for a look-alike the wake phrase it belongs to, as the page opens the dialog. */
interface Draft {
  kind: PhraseKind;
  wakeId?: string;
}

/** Every wake phrase, few by nature, each with how many look-alikes it has. */
function useWakes() {
  return useQuery({ queryKey: [...PHRASE_KEYS.all, "wakes"], queryFn: () => api<Page<PhraseRow>>("/phrases?kind=WAKE&take=200") });
}

/** The wake words as blocks, each with its look-alikes: the wake learns to refuse the look-alikes of the word it learns,
 *  so a look-alike is added inside its word's block, and a word without any says so (KEHOACH 10.12). */
function WakeWords({
  wakes,
  onAdd,
  onPick,
  onAll,
}: {
  wakes: PhraseRow[] | undefined;
  onAdd: (draft: Draft) => void;
  onPick: (row: PhraseRow) => void;
  onAll: (wakeId: string) => void;
}) {
  const t = useTranslations("phrases");
  return (
    <LayerCard>
      <LayerCard.Secondary className="justify-between">
        <span>{t("wakeTitle")}</span>
        <Button variant="ghost" size="sm" icon={PlusIcon} onClick={() => onAdd({ kind: "WAKE" })}>
          {t("wakeAdd")}
        </Button>
      </LayerCard.Secondary>
      <LayerCard.Primary className="flex flex-col gap-4">
        <p className="m-0 text-sm text-pretty text-kumo-subtle">{t("wakeLead")}</p>
        {wakes === undefined ? null : wakes.length === 0 ? (
          <p className="m-0 text-kumo-subtle">{t("wakeNone")}</p>
        ) : (
          wakes.map((wake) => <WakeBlock key={wake.id} wake={wake} onAdd={onAdd} onPick={onPick} onAll={onAll} />)
        )}
      </LayerCard.Primary>
    </LayerCard>
  );
}

function WakeBlock({
  wake,
  onAdd,
  onPick,
  onAll,
}: {
  wake: PhraseRow;
  onAdd: (draft: Draft) => void;
  onPick: (row: PhraseRow) => void;
  onAll: (wakeId: string) => void;
}) {
  const t = useTranslations("phrases");
  const near = useQuery({
    queryKey: [...PHRASE_KEYS.all, "near", wake.id],
    queryFn: () => api<Page<PhraseRow>>(`/phrases?kind=WAKE_NEAR&wakeId=${wake.id}&take=${kNearShown}`),
    enabled: wake.near > 0,
  });
  const rows = near.data?.rows ?? [];
  return (
    <section className="flex flex-col gap-2 border-t border-kumo-hairline pt-3 first-of-type:border-0 first-of-type:pt-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <button type="button" className={wake.active ? "font-medium hover:underline" : "font-medium text-kumo-subtle line-through hover:underline"} onClick={() => onPick(wake)}>
            {wake.text}
          </button>
          <span className="text-sm text-kumo-subtle">{[t("samplesOf", { accepted: wake.accepted, total: wake.samples }), t("wakeNear", { count: wake.near })].join(" · ")}</span>
        </span>
        <Button variant="secondary" size="sm" icon={PlusIcon} onClick={() => onAdd({ kind: "WAKE_NEAR", wakeId: wake.id })}>
          {t("wakeAddNear")}
        </Button>
      </div>
      {wake.near === 0 ? (
        <p className="m-0 text-sm text-pretty text-kumo-danger">{t("wakeNearMissing")}</p>
      ) : (
        <div className="flex flex-wrap items-center gap-1.5">
          {rows.map((one) => (
            <button
              key={one.id}
              type="button"
              onClick={() => onPick(one)}
              className={`rounded-md bg-kumo-tint px-2 py-0.5 text-sm hover:bg-kumo-fill ${one.active ? "" : "text-kumo-subtle line-through"}`}
            >
              {one.text}
            </button>
          ))}
          {wake.near > rows.length && rows.length > 0 ? (
            <Button variant="ghost" size="sm" onClick={() => onAll(wake.id)}>
              {t("nearMore", { count: wake.near - rows.length })}
            </Button>
          ) : null}
        </div>
      )}
    </section>
  );
}

/** The tool for the whole list: every command of a command set as a phrase, those already there kept. */
function ImportCard({ onDone }: { onDone: () => void }) {
  const t = useTranslations("phrases");
  const notify = useNotify();
  const sets = useCommandSets(true);
  const [chosen, setChosen] = useState("");
  const setId = chosen || sets.data?.rows[0]?.id || "";
  const take = useMutation({
    mutationFn: () => api<{ added: number; kept: number }>("/phrases/import", { method: "POST", json: { commandSetId: setId } }),
    onSuccess: (result) => {
      notify.done(t("imported", { added: result.added, kept: result.kept }));
      onDone();
    },
    onError: notify.failed,
  });
  return (
    <AsideCard title={t("importTitle")}>
      <div className="flex flex-col gap-3">
        <p className="m-0 text-sm text-pretty text-kumo-subtle">{t("importLead")}</p>
        {sets.data && sets.data.rows.length === 0 ? (
          <p className="m-0 text-sm text-kumo-subtle">{t("importNone")}</p>
        ) : (
          <>
            <Select
              label={t("importSet")}
              value={setId}
              onValueChange={(next) => setChosen(String(next ?? ""))}
              items={Object.fromEntries((sets.data?.rows ?? []).map((one) => [one.id, one.name]))}
              className="w-full"
            />
            <Button variant="secondary" size="sm" icon={DownloadSimpleIcon} className="self-start" loading={take.isPending} disabled={!setId} onClick={() => take.mutate()}>
              {t("importGo")}
            </Button>
          </>
        )}
      </div>
    </AsideCard>
  );
}

function EditPhrase({
  phrase,
  draft,
  wakes,
  onClose,
  onDone,
}: {
  phrase: PhraseRow | null;
  draft: Draft | null;
  wakes: PhraseRow[];
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useTranslations("phrases");
  const common = useTranslations("common");
  const notify = useNotify();
  const faultOf = useFault();
  const [text, setText] = useState(phrase?.text ?? "");
  const [kind, setKind] = useState<PhraseKind>(phrase?.kind ?? draft?.kind ?? "COMMAND");
  const [commandId, setCommandId] = useState(phrase?.commandId ?? "");
  const [wakeId, setWakeId] = useState(phrase?.wake?.id ?? draft?.wakeId ?? "");
  const near = (phrase?.kind ?? kind) === "WAKE_NEAR";
  const locked = (phrase?.samples ?? 0) > 0;
  const lines = phrase ? [text] : text.split("\n").map((one) => one.trim()).filter(Boolean);
  const many = lines.length > 1;
  const tooMany = lines.length > BATCH_MAX;
  const save = useMutation({
    mutationFn: async () => {
      if (phrase) {
        const saved = await api<PhraseRow>(`/phrases/${phrase.id}`, {
          method: "PATCH",
          json: {
            ...(locked ? {} : { text }),
            ...(phrase.kind === "COMMAND" ? { commandId: commandId.trim() || null } : {}),
            ...(near && wakeId && wakeId !== phrase.wake?.id ? { wakeId } : {}),
          },
        });
        return t("saved", { text: saved.text });
      }
      if (many) {
        const made = await api<{ added: number; kept: number }>("/phrases/many", { method: "POST", json: { kind, texts: lines, ...(near ? { wakeId } : {}) } });
        return t("imported", { added: made.added, kept: made.kept });
      }
      const made = await api<PhraseRow>("/phrases", {
        method: "POST",
        json: { text: lines[0], kind, ...(kind === "COMMAND" && commandId.trim() ? { commandId: commandId.trim() } : {}), ...(near ? { wakeId } : {}) },
      });
      return t("added", { text: made.text });
    },
    onSuccess: (said) => {
      notify.done(said);
      onDone();
      onClose();
    },
    onError: shownInline,
  });
  return (
    <LayerDialog.Root open onOpenChange={(open) => (open ? null : onClose())} dismissDisabled={save.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{phrase ? t("editTitle") : t("addTitle")}</LayerDialog.Title>
        <LayerDialog.Description>{locked ? t("lockedLead", { count: phrase?.samples ?? 0 }) : t("addLead")}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            {phrase ? (
              <Input label={t("text")} value={text} disabled={locked} onChange={(event) => setText(event.target.value)} />
            ) : (
              <Textarea label={t("texts")} description={tooMany ? t("textsTooMany", { max: BATCH_MAX }) : t("textsHint")} rows={4} value={text} onChange={(event) => setText(event.target.value)} />
            )}
            {phrase ? null : (
              <Select
                label={t("kind")}
                value={kind}
                onValueChange={(next) => setKind((next as PhraseKind | null) ?? "COMMAND")}
                items={{ WAKE: t("kind_WAKE"), WAKE_NEAR: t("kind_WAKE_NEAR"), COMMAND: t("kind_COMMAND") }}
                className="w-full"
              />
            )}
            {near ? (
              <Select
                label={t("wakeLabel")}
                description={t("wakeLabelHint")}
                placeholder={t("wakePick")}
                value={wakeId}
                onValueChange={(next) => setWakeId(String(next ?? ""))}
                items={Object.fromEntries(wakes.map((one) => [one.id, one.text]))}
                className="w-full"
              />
            ) : null}
            {(phrase?.kind ?? kind) === "COMMAND" && !many ? (
              <Input label={t("commandId")} description={t("commandIdHint")} className="font-mono" value={commandId} onChange={(event) => setCommandId(event.target.value)} />
            ) : null}
            {save.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(save.error)} /> : null}
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary loading={save.isPending} disabled={lines.length === 0 || tooMany || (near && !wakeId)} onClick={() => save.mutate()}>
            {phrase ? t("save") : many ? t("addMany", { count: lines.length }) : t("add")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}

function RemovePhrase({ phrase, onClose, onDone }: { phrase: PhraseRow; onClose: () => void; onDone: () => void }) {
  const t = useTranslations("phrases");
  const common = useTranslations("common");
  const notify = useNotify();
  const remove = useMutation({
    mutationFn: () => api<void>(`/phrases/${phrase.id}`, { method: "DELETE" }),
    onSuccess: () => {
      notify.done(t("removed", { text: phrase.text }));
      onDone();
      onClose();
    },
    onError: notify.failed,
  });
  return (
    <LayerDialog.Alert open onOpenChange={(open) => (open ? null : onClose())} dismissDisabled={remove.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("removeTitle", { text: phrase.text })}</LayerDialog.Title>
        <LayerDialog.Description>{t("removeAsk")}</LayerDialog.Description>
        <LayerDialog.Body>
          <p className="m-0 text-sm text-kumo-subtle">{t("removeNote")}</p>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary variant="destructive" loading={remove.isPending} onClick={() => remove.mutate()}>
            {t("remove")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Alert>
  );
}

/** The phrases speakers are asked to read, as face attendance lists a register: search, filters with counts, many rows
 *  switched or deleted at once, a dialog adding one or a pasted list, and the command-set import beside it (KEHOACH 10.12). */
export default function PhrasesPage() {
  return (
    <Suspense>
      <PhrasesList />
    </Suspense>
  );
}
