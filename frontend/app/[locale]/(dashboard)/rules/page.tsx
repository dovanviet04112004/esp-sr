"use client";

import { Button, LayerDialog } from "@cloudflare/kumo";
import { PauseIcon, PencilSimpleIcon, PlayIcon, PlusIcon, TrashIcon } from "@phosphor-icons/react";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { Suspense, useEffect, useState } from "react";

import { RuleDialog } from "@/components/rules/rule-dialog";
import { RULE_KEYS, useTriggerLine, type RuleRow } from "@/components/rules/shared";
import { BatchButton } from "@/components/tables/batch";
import { DataTable, type Column, type RowAction } from "@/components/tables/data-table";
import { FilterBar, useSettled } from "@/components/ui/filter-bar";
import { useNotify } from "@/components/ui/notify";
import { PageHeader } from "@/components/ui/page";
import { StatePill } from "@/components/ui/pill";
import { api } from "@/lib/api";
import { useSession } from "@/lib/auth";
import type { Role } from "@/lib/nav";
import type { Page } from "@/lib/socket";
import { useUrlState } from "@/lib/url-state";

const kPage = 50;
const kNowMs = 60_000;

function Rules({ role }: { role: Role }) {
  const t = useTranslations("rules");
  const format = useFormatter();
  const now = useNow({ updateInterval: kNowMs });
  const triggerLine = useTriggerLine();
  const cache = useQueryClient();
  const notify = useNotify();
  const { user } = useSession();
  const [url, setUrl] = useUrlState({ q: "" });
  const [typed, setTyped] = useState(url.q);
  const settled = useSettled(typed.trim());
  const [editing, setEditing] = useState<RuleRow | "new" | null>(null);
  const [removing, setRemoving] = useState<RuleRow | null>(null);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    if (settled !== url.q) {
      setUrl({ q: settled });
    }
  }, [settled, url.q, setUrl]);

  const key = url.q ? `search=${encodeURIComponent(url.q)}` : "";
  const rules = useInfiniteQuery({
    queryKey: RULE_KEYS.list(key),
    initialPageParam: 0,
    queryFn: ({ pageParam }) => api<Page<RuleRow>>(`/rules?${key}${key ? "&" : ""}skip=${pageParam}&take=${kPage}`),
    getNextPageParam: (last, pages) => {
      const shown = pages.reduce((sum, one) => sum + one.rows.length, 0);
      return shown < last.total ? shown : undefined;
    },
  });
  const rows = rules.data?.pages.flatMap((page) => page.rows);
  const first = rules.data?.pages[0];
  const toggle = useMutation({
    mutationFn: (rule: RuleRow) => api<RuleRow>(`/rules/${rule.id}`, { method: "PATCH", json: { active: !rule.active } }),
    onSuccess: (saved) => {
      void cache.invalidateQueries({ queryKey: RULE_KEYS.all });
      notify.done(saved.active ? t("turnedOn", { name: saved.name }) : t("turnedOff", { name: saved.name }));
    },
    onError: notify.failed,
  });

  const scopeOf = (rule: RuleRow) =>
    rule.scope === "ALL"
      ? t("scope_ALL")
      : rule.scope === "GROUP"
        ? t("scopeGroup", { name: rule.group?.name ?? "—" })
        : rule.scope === "OWNER"
          ? t("scopeOwner", { name: rule.owner?.name ?? "—" })
          : t("scopeDevice", { device: rule.deviceId ?? "—" });
  const mine = (rule: RuleRow) => role === "ADMIN" || rule.createdBy.id === user?.id;
  const columns: Column<RuleRow>[] = [
    {
      id: "rule",
      header: t("rule"),
      priority: 1,
      card: (row) => row.name,
      cell: (row) => (
        <span className="flex min-w-0 flex-col">
          <span className="truncate font-medium">{row.name}</span>
          <span className="truncate text-sm text-kumo-subtle">{triggerLine(row.trigger, row.params)}</span>
        </span>
      ),
    },
    {
      id: "state",
      header: t("state"),
      priority: 1,
      cell: (row) => <StatePill tone={row.active ? "good" : "idle"}>{row.active ? t("on") : t("off")}</StatePill>,
    },
    { id: "scope", header: t("scope"), priority: 2, cell: (row) => <span className="whitespace-nowrap">{scopeOf(row)}</span> },
    { id: "action", header: t("action"), priority: 2, cell: (row) => <span className="whitespace-nowrap">{t(`action_${row.action}`)}</span> },
    {
      id: "fired",
      header: t("lastFired"),
      priority: 3,
      cell: (row) =>
        row.lastFiredAt ? (
          <span className="whitespace-nowrap">{format.relativeTime(new Date(row.lastFiredAt), now)}</span>
        ) : (
          <span className="text-kumo-subtle">{t("neverFired")}</span>
        ),
    },
    ...(role === "USER"
      ? []
      : [
          {
            id: "by",
            header: t("by"),
            priority: 3 as const,
            cell: (row: RuleRow) => <span className="whitespace-nowrap">{row.createdBy.name}</span>,
          },
        ]),
  ];
  const actionsOf = (row: RuleRow): RowAction[] =>
    mine(row)
      ? [
          { key: "edit", label: t("edit"), icon: PencilSimpleIcon, onSelect: () => setEditing(row) },
          {
            key: "toggle",
            label: row.active ? t("turnOff") : t("turnOn"),
            icon: row.active ? PauseIcon : PlayIcon,
            onSelect: () => toggle.mutate(row),
          },
          { key: "remove", label: t("remove"), icon: TrashIcon, danger: true, onSelect: () => setRemoving(row) },
        ]
      : [];

  return (
    <>
      <PageHeader
        title={t("title")}
        description={t(role === "USER" ? "leadMine" : "lead")}
        actions={
          <Button variant="primary" icon={PlusIcon} onClick={() => setEditing("new")}>
            {t("add")}
          </Button>
        }
      />
      <FilterBar search={{ value: typed, onChange: setTyped, placeholder: t("searchHint") }} filters={[]} />
      <DataTable
        id="rules"
        columns={columns}
        rows={rows}
        keyOf={(row) => row.id}
        pending={rules.isPending}
        failed={rules.isError}
        onRetry={() => void rules.refetch()}
        empty={url.q ? t("noMatch") : t("empty")}
        emptyHint={url.q ? t("noMatchHint") : t("emptyHint")}
        cardLead="rule"
        cardTrailing="state"
        onRowClick={(row) => (mine(row) ? setEditing(row) : undefined)}
        rowActions={actionsOf}
        selectable
        chosen={chosen}
        onChosenChange={setChosen}
        bulk={(picked) => {
          const own = picked.filter(mine);
          const off = own.filter((row) => !row.active).map((row) => row.id);
          const on = own.filter((row) => row.active).map((row) => row.id);
          const all = own.map((row) => row.id);
          const done = () => setChosen(new Set());
          return (
            <>
              {off.length > 0 ? (
                <BatchButton
                  path="/rules/state-many"
                  ids={off}
                  extra={{ active: true }}
                  icon={PlayIcon}
                  label={t("turnOnMany", { count: off.length })}
                  invalidate={[RULE_KEYS.all]}
                  said={(count) => t("turnedOnMany", { count })}
                  onDone={done}
                />
              ) : null}
              {on.length > 0 ? (
                <BatchButton
                  path="/rules/state-many"
                  ids={on}
                  extra={{ active: false }}
                  icon={PauseIcon}
                  label={t("turnOffMany", { count: on.length })}
                  invalidate={[RULE_KEYS.all]}
                  said={(count) => t("turnedOffMany", { count })}
                  onDone={done}
                />
              ) : null}
              {all.length > 0 ? (
                <BatchButton
                  path="/rules/delete-many"
                  ids={all}
                  variant="secondary-destructive"
                  icon={TrashIcon}
                  label={t("removeMany", { count: all.length })}
                  confirm={{ title: t("removeManyTitle", { count: all.length }), warn: t("removeManyWarn"), action: t("removeMany", { count: all.length }) }}
                  invalidate={[RULE_KEYS.all]}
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
                onMore: rules.hasNextPage ? () => void rules.fetchNextPage() : undefined,
                loading: rules.isFetchingNextPage,
              }
            : undefined
        }
      />
      {editing ? <RuleDialog role={role} rule={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} /> : null}
      {removing ? <RemoveRule rule={removing} onClose={() => setRemoving(null)} /> : null}
    </>
  );
}

function RemoveRule({ rule, onClose }: { rule: RuleRow; onClose: () => void }) {
  const t = useTranslations("rules");
  const common = useTranslations("common");
  const cache = useQueryClient();
  const notify = useNotify();
  const remove = useMutation({
    mutationFn: () => api<void>(`/rules/${rule.id}`, { method: "DELETE" }),
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: RULE_KEYS.all });
      notify.done(t("removed", { name: rule.name }));
      onClose();
    },
    onError: notify.failed,
  });
  return (
    <LayerDialog.Alert open onOpenChange={(open) => (open ? null : onClose())} dismissDisabled={remove.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("removeTitle", { name: rule.name })}</LayerDialog.Title>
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

/** Reminder rules (KEHOACH 10.11), as face attendance's lists: a USER sees and sets the rules of their own boards. */
export default function RulesPage() {
  const { user } = useSession();
  return <Suspense>{user ? <Rules role={user.role as Role} /> : null}</Suspense>;
}
