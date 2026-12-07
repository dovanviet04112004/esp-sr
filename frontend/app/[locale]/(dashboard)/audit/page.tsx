"use client";

import { Button, LayerDialog, LinkButton } from "@cloudflare/kumo";
import { ArrowSquareOutIcon, FunnelSimpleIcon } from "@phosphor-icons/react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import { Suspense, useEffect, useState } from "react";

import { DataTable, PersonCell, type Column } from "@/components/tables/data-table";
import { FilterBar, useSettled } from "@/components/ui/filter-bar";
import { Facts, PageHeader } from "@/components/ui/page";
import { api } from "@/lib/api";
import { reachOf } from "@/lib/format";
import type { Page } from "@/lib/socket";
import { useUrlState } from "@/lib/url-state";

interface Entry {
  id: string;
  ts: string;
  action: string;
  subjectType: string;
  subjectId: string;
  subjectName: string | null;
  meta: Record<string, unknown> | null;
  actor: { id: string; email: string | null; phone: string | null; name: string } | null;
}

interface Vocabulary {
  actions: string[];
  subjects: string[];
}

interface Actor {
  id: string;
  email: string | null;
  phone: string | null;
  name: string;
}

// A subject with a page of its own; the rest are read here only.
const SUBJECT_PAGE: Record<string, (id: string) => string> = {
  device: (id) => `/devices/${id}`,
  command_set: (id) => `/command-sets/${id}`,
  job: (id) => `/jobs/${id}`,
  chain: (id) => `/training/${id}`,
  release: (id) => `/releases/${id}`,
};

const kPage = 50;

/** The machine a row was written for when no account acted, as a release a machine sent (KEHOACH 10.10). */
function machineOf(entry: Entry): string | null {
  const machine = entry.meta?.machine;
  return entry.actor === null && typeof machine === "string" ? machine : null;
}
// The people who act are staff, and few: the picker opens with all of them up to the api's largest page.
const kActorsShown = 200;
const DEFAULTS = { from: "", to: "", action: "", subjectType: "", subjectId: "", actorId: "" };
// Writes recorded by route alone that a reader knows by another name: signing in and out.
const ROUTE_ACTIONS: Record<string, "routeLogin" | "routeLogout"> = { "/api/auth/login": "routeLogin", "/api/auth/logout": "routeLogout" };

/** The catalogue name of an action or a subject, or the raw name for one added since. */
function useVocabularyNames(): { actionName: (action: string) => string; subjectName: (subject: string) => string } {
  const actions = useTranslations("auditActions");
  const audit = useTranslations("audit");
  return {
    actionName: (action) => {
      const key = action.replace(/\./g, "_");
      return actions.has(key as never) ? actions(key as never) : action;
    },
    subjectName: (subject) => {
      const key = `subject_${subject}`;
      return audit.has(key as never) ? audit(key as never) : subject;
    },
  };
}

type Move = { from: unknown; to: unknown };

/** The fields a change moved, when the entry's detail is a from-and-to patch. */
function movesOf(meta: Record<string, unknown> | null): [string, Move][] | null {
  const pairs = Object.entries(meta ?? {});
  const moved = pairs.filter((pair): pair is [string, Move] => {
    const value = pair[1];
    return typeof value === "object" && value !== null && "from" in value && "to" in value;
  });
  return pairs.length > 0 && moved.length === pairs.length ? moved : null;
}

function Trail() {
  const t = useTranslations("audit");
  const common = useTranslations("common");
  const format = useFormatter();
  const { actionName, subjectName } = useVocabularyNames();
  const doneAs = (row: Pick<Entry, "action" | "subjectType" | "subjectId">) => {
    const named = row.subjectType === "route" ? ROUTE_ACTIONS[row.subjectId] : undefined;
    return named ? t(named) : actionName(row.action);
  };
  const [url, setUrl] = useUrlState(DEFAULTS);
  const [typed, setTyped] = useState(url.subjectId);
  const settled = useSettled(typed.trim());
  const [open, setOpen] = useState<Entry | null>(null);

  useEffect(() => {
    if (settled !== url.subjectId) {
      setUrl({ subjectId: settled });
    }
  }, [settled, url.subjectId, setUrl]);

  const vocabulary = useQuery({ queryKey: ["audit", "vocabulary"], staleTime: Infinity, queryFn: () => api<Vocabulary>("/audit/vocabulary") });
  const actors = useQuery({ queryKey: ["users", "pick"], queryFn: () => api<Page<Actor>>(`/users?take=${kActorsShown}`) });

  const filter = new URLSearchParams(Object.entries(url).filter(([, value]) => value !== ""));
  const key = filter.toString();
  const entries = useInfiniteQuery({
    queryKey: ["audit", "list", key],
    initialPageParam: "",
    queryFn: ({ pageParam }) => {
      const query = new URLSearchParams(key);
      query.set("take", String(kPage));
      if (pageParam) {
        query.set("cursor", pageParam);
      }
      return api<Page<Entry>>(`/audit?${query.toString()}`);
    },
    getNextPageParam: (last) => last.next ?? undefined,
  });
  const rows = entries.data?.pages.flatMap((page) => page.rows);
  const counted = entries.data?.pages[0];
  const filtering = key !== "";

  const columns: Column<Entry>[] = [
    {
      id: "at",
      header: t("at"),
      priority: 1,
      cell: (row) => <span className="whitespace-nowrap tabular-nums">{format.dateTime(new Date(row.ts), "medium")}</span>,
    },
    { id: "action", header: t("action"), priority: 1, truncate: true, card: (row) => doneAs(row), cell: (row) => doneAs(row) },
    {
      id: "subject",
      header: t("subject"),
      priority: 1,
      truncate: true,
      card: (row) =>
        row.subjectType === "route" && ROUTE_ACTIONS[row.subjectId] !== undefined
          ? (row.actor?.email ?? row.actor?.phone ?? "—")
          : (row.subjectName ?? row.subjectId),
      cell: (row) => {
        const signing = row.subjectType === "route" && ROUTE_ACTIONS[row.subjectId] !== undefined;
        return (
          <span className="flex min-w-0 flex-col">
            <span className="truncate">{signing ? (row.actor?.email ?? row.actor?.phone ?? "—") : (row.subjectName ?? row.subjectId)}</span>
            <span className="truncate text-sm text-kumo-subtle">{subjectName(signing ? "user" : row.subjectType)}</span>
          </span>
        );
      },
    },
    {
      id: "actor",
      header: t("actor"),
      priority: 2,
      cell: (row) =>
        row.actor ? (
          <PersonCell name={row.actor.name} code={reachOf(row.actor)} />
        ) : (
          <PersonCell name={machineOf(row) ? t("machine", { name: machineOf(row) ?? "" }) : t("system")} />
        ),
    },
  ];

  const pageOf = open ? SUBJECT_PAGE[open.subjectType] : undefined;
  const moves = open ? movesOf(open.meta) : null;
  const shown = (value: unknown) => (value === null || value === undefined || value === "" ? common("empty") : String(value));

  return (
    <>
      <PageHeader title={t("title")} description={t("lead")} />
      <FilterBar
        search={{ value: typed, onChange: setTyped, placeholder: t("subjectIdHint") }}
        range={{ from: url.from, to: url.to, onFrom: (next) => setUrl({ from: next }), onTo: (next) => setUrl({ to: next }) }}
        filters={[
          {
            key: "subject",
            label: t("subject"),
            value: url.subjectType,
            onChange: (next) => setUrl({ subjectType: next }),
            items: { "": t("anySubject"), ...Object.fromEntries((vocabulary.data?.subjects ?? []).map((one) => [one, subjectName(one)])) },
          },
          {
            key: "action",
            label: t("action"),
            value: url.action,
            searchable: true,
            onChange: (next) => setUrl({ action: next }),
            items: { "": t("anyAction"), ...Object.fromEntries((vocabulary.data?.actions ?? []).map((one) => [one, actionName(one)])) },
          },
          {
            key: "actor",
            label: t("actor"),
            value: url.actorId,
            searchable: true,
            onChange: (next) => setUrl({ actorId: next }),
            items: { "": t("anyActor"), ...Object.fromEntries((actors.data?.rows ?? []).map((one) => [one.id, `${one.name} · ${reachOf(one)}`])) },
          },
        ]}
      />
      <DataTable
        id="audit"
        columns={columns}
        rows={rows}
        keyOf={(row) => row.id}
        pending={entries.isPending}
        failed={entries.isError}
        onRetry={() => void entries.refetch()}
        onRowClick={setOpen}
        empty={filtering ? t("empty") : t("emptyAll")}
        emptyHint={filtering ? t("emptyHint") : undefined}
        cardLead="action"
        cardTrailing="at"
        paging={
          counted
            ? {
                shown: rows?.length ?? 0,
                total: counted.total,
                exact: counted.totalIsExact,
                onMore: entries.hasNextPage ? () => void entries.fetchNextPage() : undefined,
                loading: entries.isFetchingNextPage,
              }
            : undefined
        }
      />

      <LayerDialog.Root open={open !== null} onOpenChange={(next) => !next && setOpen(null)}>
        <LayerDialog.Content size="lg" closeLabel={common("close")}>
          <LayerDialog.Title>{open ? doneAs(open) : t("title")}</LayerDialog.Title>
          <LayerDialog.Body>
            {open ? (
              <div className="flex flex-col gap-4">
                <Facts
                  rows={[
                    [t("at"), format.dateTime(new Date(open.ts), { dateStyle: "medium", timeStyle: "medium" })],
                    [t("action"), <span key="action" className="font-mono text-sm">{open.action}</span>],
                    [t("subject"), `${subjectName(open.subjectType)} · ${open.subjectName ?? open.subjectId}`],
                    [t("actor"), open.actor ? `${open.actor.name} · ${reachOf(open.actor)}` : machineOf(open) ? t("machine", { name: machineOf(open) ?? "" }) : t("system")],
                  ]}
                />
                <div className="flex flex-col gap-1.5">
                  <span className="font-medium">{t("meta")}</span>
                  {moves ? (
                    <Facts rows={moves.map(([field, move]) => [field, `${shown(move.from)} → ${shown(move.to)}`])} />
                  ) : open.meta ? (
                    <pre className="m-0 overflow-x-auto rounded-lg bg-kumo-tint p-3 font-mono text-sm break-all whitespace-pre-wrap">
                      {JSON.stringify(open.meta, null, 2)}
                    </pre>
                  ) : (
                    <span className="text-kumo-subtle">{t("noMeta")}</span>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="secondary"
                    icon={FunnelSimpleIcon}
                    onClick={() => {
                      setTyped(open.subjectId);
                      setUrl({ subjectType: open.subjectType, subjectId: open.subjectId });
                      setOpen(null);
                    }}
                  >
                    {t("sameSubject")}
                  </Button>
                  {pageOf ? (
                    <LinkButton href={pageOf(open.subjectId)} variant="secondary" icon={ArrowSquareOutIcon}>
                      {t("openSubject")}
                    </LinkButton>
                  ) : null}
                </div>
              </div>
            ) : null}
          </LayerDialog.Body>
        </LayerDialog.Content>
      </LayerDialog.Root>
    </>
  );
}

/** Who did what to which thing, newest first, filtered and paged by the api (KEHOACH 10.12). */
export default function AuditPage() {
  return (
    <Suspense>
      <Trail />
    </Suspense>
  );
}
