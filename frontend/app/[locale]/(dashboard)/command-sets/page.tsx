"use client";

import { Banner, Button, Checkbox, Input, LayerDialog, Radio, Select, Textarea } from "@cloudflare/kumo";
import { PlusIcon, TrashIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import { Suspense, useEffect, useState } from "react";

import { useActivities } from "@/components/activities/shared";
import { faultsIn, idOf, linesOf, sendable, type CommandSetDetail, type CommandSetListRow } from "@/components/commands/command-editor";
import { useCommandSets } from "@/components/commands/send-set";
import { SpeechHead } from "@/components/nav/section-head";
import { BatchButton } from "@/components/tables/batch";
import { DataTable, type Column } from "@/components/tables/data-table";
import { FilterBar, useSettled } from "@/components/ui/filter-bar";
import { StatePill } from "@/components/ui/pill";
import { useRouter } from "@/i18n/navigation";
import { shownInline, useNotify } from "@/components/ui/notify";
import { api } from "@/lib/api";
import { useFault } from "@/lib/fault";
import { commandSetSchema } from "@/lib/generated/command_set";
import { JOURNAL_OTHER_KEY } from "@/lib/generated/journal";
import type { CommandSetKind, Page } from "@/lib/socket";
import { useUrlState } from "@/lib/url-state";

const kPage = 50;
const PASTE = "paste";
const EMPTY = "empty";
// Fewer sets than this are found by eye.
const kFewSets = 8;
const DEFAULTS = { q: "" };

function CommandSetsList() {
  const t = useTranslations("commands");
  const format = useFormatter();
  const router = useRouter();
  const [url, setUrl] = useUrlState(DEFAULTS);
  const [typed, setTyped] = useState(url.q);
  const settled = useSettled(typed.trim());
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    if (settled !== url.q) {
      setUrl({ q: settled });
    }
  }, [settled, url.q, setUrl]);

  const sets = useInfiniteQuery({
    queryKey: ["command-sets", "list", url.q],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => {
      const query = new URLSearchParams({ skip: String(pageParam), take: String(kPage) });
      if (url.q) {
        query.set("search", url.q);
      }
      return api<Page<CommandSetListRow>>(`/command-sets?${query.toString()}`);
    },
    getNextPageParam: (last, pages) => {
      const shown = pages.reduce((sum, one) => sum + one.rows.length, 0);
      return shown < last.total ? shown : undefined;
    },
  });
  const rows = sets.data?.pages.flatMap((page) => page.rows);
  const first = sets.data?.pages[0];
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());

  const holds = (row: CommandSetListRow) => (row.kind === "ACTIVITIES" ? t("holdsWork", { count: row.activityCount }) : t("holdsCommands", { count: row.commandCount }));
  const columns: Column<CommandSetListRow>[] = [
    {
      id: "name",
      header: t("name"),
      priority: 1,
      card: (row) => row.name,
      cell: (row) => (
        <span className="flex min-w-0 flex-col">
          <span className="truncate font-medium">{row.name}</span>
          <span className="max-w-md truncate text-sm text-kumo-subtle">{row.phrases.join(", ") + (row.commandCount + row.activityCount > row.phrases.length ? ", …" : "")}</span>
        </span>
      ),
    },
    {
      id: "kind",
      header: t("kind"),
      priority: 1,
      card: (row) => holds(row),
      cell: (row) => <span className="whitespace-nowrap tabular-nums">{holds(row)}</span>,
    },
    {
      id: "devices",
      header: t("deviceCount"),
      priority: 2,
      card: (row) => (row.deviceCount > 0 ? t("boardsUsing", { count: row.deviceCount }) : t("boardsNone")),
      cell: (row) =>
        row.deviceCount === 0 ? (
          <span className="text-kumo-subtle">{t("boardsNone")}</span>
        ) : (
          <span className="flex flex-wrap items-center gap-1.5">
            <span className="truncate">
              {row.boards.map((one) => one.name ?? one.deviceId).join(", ")}
              {row.deviceCount > row.boards.length ? t("boardsMore", { count: row.deviceCount - row.boards.length }) : ""}
            </span>
            {row.behindCount > 0 ? <StatePill tone="waiting">{t("behindCount", { count: row.behindCount })}</StatePill> : null}
          </span>
        ),
    },
    {
      id: "updated",
      header: t("updatedAt"),
      priority: 3,
      cell: (row) => <span className="whitespace-nowrap">{format.dateTime(new Date(row.updatedAt), "medium")}</span>,
    },
  ];

  return (
    <>
      <SpeechHead
        lead={t("lead")}
        actions={
          <Button variant="primary" icon={PlusIcon} onClick={() => setAdding(true)}>
            {t("add")}
          </Button>
        }
      />
      {url.q || (first?.total ?? 0) > kFewSets ? <FilterBar search={{ value: typed, onChange: setTyped, placeholder: t("searchHint") }} /> : null}
      <DataTable
        id="command-sets"
        columns={columns}
        rows={rows}
        keyOf={(row) => row.id}
        pending={sets.isPending}
        failed={sets.isError}
        onRetry={() => void sets.refetch()}
        empty={url.q ? t("noMatch") : t("empty")}
        emptyHint={url.q ? t("noMatchHint") : t("emptyHint")}
        cardLead="name"
        cardTrailing="kind"
        rowHref={(row) => `/command-sets/${row.id}`}
        selectable
        chosen={chosen}
        onChosenChange={setChosen}
        bulk={(picked) => {
          const free = picked.filter((row) => row.deviceCount === 0).map((row) => row.id);
          return free.length > 0 ? (
            <BatchButton
              path="/command-sets/delete-many"
              desk
              ids={free}
              variant="secondary-destructive"
              icon={TrashIcon}
              label={t("removeMany", { count: free.length })}
              confirm={{ title: t("removeManyTitle", { count: free.length }), warn: t("removeManyWarn", { kept: picked.length - free.length }), action: t("removeMany", { count: free.length }) }}
              invalidate={[["command-sets"]]}
              said={(count) => t("removedMany", { count })}
              onDone={() => setChosen(new Set())}
            />
          ) : (
            <span className="text-sm text-kumo-subtle">{t("removeNoneFree")}</span>
          );
        }}
        paging={
          first
            ? {
                shown: rows?.length ?? 0,
                total: first.total,
                exact: first.totalIsExact,
                onMore: sets.hasNextPage ? () => void sets.fetchNextPage() : undefined,
                loading: sets.isFetchingNextPage,
              }
            : undefined
        }
      />
      {adding ? <AddSet open onOpenChange={setAdding} onMade={(id) => router.push(`/command-sets/${id}`)} /> : null}
    </>
  );
}

/** Name a new set and say what it holds: commands, from a copy of a set or a command_set file pasted in, or kinds of work
 *  ticked here (KEHOACH 10.17). */
function AddSet({ open, onOpenChange, onMade }: { open: boolean; onOpenChange: (open: boolean) => void; onMade: (id: string) => void }) {
  const t = useTranslations("commands");
  const common = useTranslations("common");
  const cache = useQueryClient();
  const notify = useNotify();
  const faultOf = useFault();
  const sets = useCommandSets(open);
  const works = useActivities();
  const [name, setName] = useState("");
  const [kind, setKind] = useState<CommandSetKind>("COMMANDS");
  const [activityIds, setActivityIds] = useState<string[]>([]);
  // Every set of work holds it (KEHOACH 10.17), so it is ticked and stays so; the api adds it by itself.
  const fixed = works.data?.rows.find((one) => one.key === JOURNAL_OTHER_KEY);
  const [from, setFrom] = useState("");
  const [pasted, setPasted] = useState("");
  const [words, setWords] = useState("");
  const copies = (sets.data?.rows ?? []).filter((one) => one.kind === "COMMANDS");
  const source = from || EMPTY;
  const parsed = (() => {
    try {
      return commandSetSchema.shape.commands.safeParse((JSON.parse(pasted) as { commands?: unknown }).commands);
    } catch {
      return null;
    }
  })();
  const make = useMutation({
    mutationFn: async () => {
      if (kind === "ACTIVITIES") {
        return api<CommandSetDetail>("/command-sets", { method: "POST", json: { name: name.trim(), kind, activityIds } });
      }
      if (source === EMPTY) {
        const first = words.split("\n").map((one) => one.trim()).filter(Boolean);
        return api<CommandSetDetail>("/command-sets", { method: "POST", json: { name: name.trim(), kind, commands: first.map((text) => ({ id: idOf(text), text })) } });
      }
      const commands =
        source === PASTE
          ? parsed?.data?.map(({ id, text, response }) => ({ id, text, ...(response ? { response } : {}) }))
          : sendable(linesOf(await api<CommandSetDetail>(`/command-sets/${source}`)));
      return api<CommandSetDetail>("/command-sets", { method: "POST", json: { name: name.trim(), kind, commands } });
    },
    onSuccess: (made) => {
      void cache.invalidateQueries({ queryKey: ["command-sets"] });
      notify.done(t("created", { name: made.name }));
      onMade(made.id);
    },
    onError: shownInline,
  });
  // Lines of a pasted file that tie with another, found before the api is asked.
  const tied = parsed?.success
    ? Object.keys(faultsIn(parsed.data.map((one) => ({ ...one, response: one.response ?? null, reply: "" })), () => "")).map((at) => Number(at) + 1)
    : [];
  const typedIds = words.split("\n").map((one) => idOf(one)).filter(Boolean);
  const filled =
    kind === "ACTIVITIES"
      ? fixed !== undefined || activityIds.length > 0
      : source === EMPTY
        ? typedIds.length > 0 && new Set(typedIds).size === typedIds.length
        : source !== PASTE || (parsed?.success === true && tied.length === 0);
  const ready = name.trim() !== "" && filled;
  return (
    <LayerDialog.Root open={open} onOpenChange={onOpenChange} dismissDisabled={make.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("addTitle")}</LayerDialog.Title>
        <LayerDialog.Description>{t("addLead")}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            <Input label={t("name")} value={name} onChange={(e) => setName(e.target.value)} />
            <Radio.Group legend={t("kind")} description={t("kindHint")} value={kind} onValueChange={(next) => setKind(next as CommandSetKind)}>
              <Radio.Item value="COMMANDS" label={t("kindLong_COMMANDS")} />
              <Radio.Item value="ACTIVITIES" label={t("kindLong_ACTIVITIES")} />
            </Radio.Group>
            {kind === "ACTIVITIES" ? (
              <Checkbox.Group
                legend={t("worksLegend")}
                value={fixed ? [fixed.id, ...activityIds] : activityIds}
                onValueChange={(next) => setActivityIds(next.filter((id) => id !== fixed?.id))}
                className="max-h-72 overflow-y-auto"
              >
                {(works.data?.rows ?? []).map((one) => (
                  <Checkbox.Item key={one.id} value={one.id} disabled={one === fixed} label={one === fixed ? t("workFixed", { name: one.name }) : one.name} />
                ))}
              </Checkbox.Group>
            ) : (
              <Select
                label={t("startFrom")}
                value={source}
                onValueChange={(next) => setFrom(String(next ?? ""))}
                items={{
                  [EMPTY]: t("startEmpty"),
                  ...Object.fromEntries(copies.map((one) => [one.id, t("copyOf", { name: one.name })])),
                  [PASTE]: t("pasteJson"),
                }}
                className="w-full"
              />
            )}
            {kind === "COMMANDS" && source === EMPTY ? (
              <Textarea
                label={t("wordsLabel")}
                description={typedIds.length > new Set(typedIds).size ? t("wordsTied") : t("wordsHint")}
                placeholder={t("wordsExample")}
                rows={5}
                value={words}
                onChange={(e) => setWords(e.target.value)}
              />
            ) : null}
            {kind === "COMMANDS" && source === PASTE ? (
              <Textarea
                label={t("json")}
                description={pasted && !parsed?.success ? t("jsonBad") : tied.length > 0 ? t("jsonTied", { lines: tied.join(", ") }) : t("jsonHint")}
                rows={6}
                className="font-mono"
                value={pasted}
                onChange={(e) => setPasted(e.target.value)}
              />
            ) : null}
            {make.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(make.error)} /> : null}
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary loading={make.isPending} disabled={!ready} onClick={() => make.mutate()}>
            {t("addSubmit")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}

/** The command sets boards may be sent, searched and paged by the api (KEHOACH 10.6, 10.12). */
export default function CommandSetsPage() {
  return (
    <Suspense>
      <CommandSetsList />
    </Suspense>
  );
}
