"use client";

import { Banner, Button, Input, LayerDialog, Select } from "@cloudflare/kumo";
import { KeyIcon, LockIcon, LockOpenIcon, PlusIcon, UserGearIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import { Suspense, useEffect, useState } from "react";

import { DataTable, PersonCell, type Column, type RowAction } from "@/components/tables/data-table";
import { FilterBar, useSettled } from "@/components/ui/filter-bar";
import { shownInline, useNotify } from "@/components/ui/notify";
import { PageHeader } from "@/components/ui/page";
import { PASSWORD_MIN, PasswordField } from "@/components/ui/password-field";
import { StatePill } from "@/components/ui/pill";
import { api } from "@/lib/api";
import { useSession } from "@/lib/auth";
import { useFault } from "@/lib/fault";
import { ROLES, type Role } from "@/lib/nav";
import type { Page } from "@/lib/socket";
import { useUrlState } from "@/lib/url-state";

interface Account {
  id: string;
  email: string;
  name: string;
  role: Role;
  active: boolean;
  createdAt: string;
  deviceCount: number;
}

type Counts = Record<Role | "all" | "active" | "locked", number>;

const kPage = 50;
const DEFAULTS = { q: "", role: "", state: "" };
const KEYS = { all: ["users"] as const, counts: ["users", "counts"] as const };

function Accounts() {
  const t = useTranslations("users");
  const roleName = useTranslations("roles");
  const format = useFormatter();
  const cache = useQueryClient();
  const notify = useNotify();
  const { user } = useSession();
  const [url, setUrl] = useUrlState(DEFAULTS);
  const [typed, setTyped] = useState(url.q);
  const settled = useSettled(typed.trim());
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Account | null>(null);
  const [locking, setLocking] = useState<Account | null>(null);
  const [resetting, setResetting] = useState<Account | null>(null);

  useEffect(() => {
    if (settled !== url.q) {
      setUrl({ q: settled });
    }
  }, [settled, url.q, setUrl]);

  const filter = new URLSearchParams();
  if (url.q) {
    filter.set("search", url.q);
  }
  if (url.role) {
    filter.set("role", url.role);
  }
  if (url.state) {
    filter.set("state", url.state);
  }
  const key = filter.toString();
  const accounts = useInfiniteQuery({
    queryKey: ["users", "list", key],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => {
      const query = new URLSearchParams(key);
      query.set("skip", String(pageParam));
      query.set("take", String(kPage));
      return api<Page<Account>>(`/users?${query.toString()}`);
    },
    getNextPageParam: (last, pages) => {
      const shown = pages.reduce((sum, one) => sum + one.rows.length, 0);
      return shown < last.total ? shown : undefined;
    },
  });
  const counts = useQuery({ queryKey: KEYS.counts, queryFn: () => api<Counts>("/users/counts") });
  const rows = accounts.data?.pages.flatMap((page) => page.rows);
  const first = accounts.data?.pages[0];
  const tally = counts.data;
  const filtered = key !== "";

  const unlock = useMutation({
    mutationFn: (one: Account) => api<Account>(`/users/${one.id}`, { method: "PATCH", json: { active: true } }),
    onSuccess: (one) => {
      void cache.invalidateQueries({ queryKey: KEYS.all });
      notify.done(t("unlocked", { email: one.email }));
    },
    onError: notify.failed,
  });

  const columns: Column<Account>[] = [
    {
      id: "account",
      header: t("account"),
      priority: 1,
      card: (row) => row.name,
      cell: (row) => <PersonCell name={row.id === user?.id ? t("you", { name: row.name }) : row.name} code={row.email} />,
    },
    { id: "role", header: t("role"), priority: 1, cell: (row) => <span className="whitespace-nowrap">{roleName(row.role)}</span> },
    {
      id: "state",
      header: t("state"),
      priority: 2,
      cell: (row) => <StatePill tone={row.active ? "good" : "idle"}>{row.active ? t("stateActive") : t("stateLocked")}</StatePill>,
    },
    { id: "boards", header: t("boards"), priority: 3, numeric: true, cell: (row) => format.number(row.deviceCount) },
    {
      id: "created",
      header: t("created"),
      priority: 3,
      cell: (row) => <span className="whitespace-nowrap">{format.dateTime(new Date(row.createdAt), "day")}</span>,
    },
  ];

  const actionsOf = (row: Account): RowAction[] => [
    { key: "edit", label: t("edit"), icon: UserGearIcon, onSelect: () => setEditing(row) },
    { key: "password", label: t("resetPassword"), icon: KeyIcon, onSelect: () => setResetting(row) },
    // Nobody locks the account they are signed in with from here; another ADMIN does it.
    ...(row.id === user?.id
      ? []
      : row.active
        ? [{ key: "lock", label: t("lock"), icon: LockIcon, danger: true, onSelect: () => setLocking(row) }]
        : [{ key: "unlock", label: t("unlock"), icon: LockOpenIcon, onSelect: () => unlock.mutate(row) }]),
  ];

  return (
    <>
      <PageHeader
        title={t("title")}
        description={t("lead")}
        actions={
          <Button variant="primary" icon={PlusIcon} onClick={() => setAdding(true)}>
            {t("add")}
          </Button>
        }
      />
      <FilterBar
        search={{ value: typed, onChange: setTyped, placeholder: t("searchHint") }}
        filters={[
          {
            key: "role",
            label: t("role"),
            value: url.role,
            onChange: (next) => setUrl({ role: next }),
            items: { "": t("roleAll"), ...Object.fromEntries(ROLES.map((role) => [role, roleName(role)])) },
            counts: tally ? { "": tally.all, ADMIN: tally.ADMIN, ENGINEER: tally.ENGINEER, USER: tally.USER } : undefined,
          },
          {
            key: "state",
            label: t("state"),
            value: url.state,
            onChange: (next) => setUrl({ state: next }),
            items: { "": t("stateAll"), active: t("stateActive"), locked: t("stateLocked") },
            counts: tally ? { "": tally.all, active: tally.active, locked: tally.locked } : undefined,
          },
        ]}
      />
      <DataTable
        id="users"
        columns={columns}
        rows={rows}
        keyOf={(row) => row.id}
        pending={accounts.isPending}
        failed={accounts.isError}
        onRetry={() => void accounts.refetch()}
        empty={filtered ? t("noMatch") : t("empty")}
        emptyHint={filtered ? t("noMatchHint") : undefined}
        cardLead="account"
        cardTrailing="state"
        cardAvatar={(row) => row.name}
        onRowClick={setEditing}
        rowActions={actionsOf}
        paging={
          first
            ? {
                shown: rows?.length ?? 0,
                total: first.total,
                exact: first.totalIsExact,
                onMore: accounts.hasNextPage ? () => void accounts.fetchNextPage() : undefined,
                loading: accounts.isFetchingNextPage,
              }
            : undefined
        }
      />

      {adding ? <AddAccount open onOpenChange={setAdding} /> : null}
      {editing ? <EditAccount account={editing} self={editing.id === user?.id} open onOpenChange={(open) => !open && setEditing(null)} /> : null}
      {resetting ? <ResetPassword account={resetting} open onOpenChange={(open) => !open && setResetting(null)} /> : null}
      <LockAccount account={locking} onClose={() => setLocking(null)} />
    </>
  );
}

function AddAccount({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useTranslations("users");
  const roleName = useTranslations("roles");
  const common = useTranslations("common");
  const cache = useQueryClient();
  const notify = useNotify();
  const faultOf = useFault();
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState<Role>("USER");
  const [password, setPassword] = useState("");
  const make = useMutation({
    mutationFn: () => api<Account>("/users", { method: "POST", json: { email: email.trim(), name: name.trim(), role, password } }),
    onSuccess: (made) => {
      void cache.invalidateQueries({ queryKey: KEYS.all });
      notify.done(t("added", { email: made.email }), t("addedHint"));
      onOpenChange(false);
    },
    onError: shownInline,
  });
  const ready = email.trim() !== "" && name.trim() !== "" && password.length >= PASSWORD_MIN;
  return (
    <LayerDialog.Root open={open} onOpenChange={onOpenChange} dismissDisabled={make.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("addTitle")}</LayerDialog.Title>
        <LayerDialog.Description>{t("addLead")}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            <Input label={t("email")} type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />
            <Input label={t("name")} value={name} onChange={(e) => setName(e.target.value)} />
            <Select
              label={t("role")}
              description={t(`roleHint_${role}`)}
              value={role}
              onValueChange={(next) => setRole(next as Role)}
              items={Object.fromEntries(ROLES.map((one) => [one, roleName(one)]))}
              className="w-full"
            />
            <PasswordField
              label={t("firstPassword")}
              description={t("passwordHint", { count: PASSWORD_MIN })}
              autoComplete="new-password"
              minLength={PASSWORD_MIN}
              strength
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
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

function EditAccount({ account, self, open, onOpenChange }: { account: Account; self: boolean; open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useTranslations("users");
  const roleName = useTranslations("roles");
  const common = useTranslations("common");
  const cache = useQueryClient();
  const notify = useNotify();
  const faultOf = useFault();
  const [name, setName] = useState(account.name);
  const [role, setRole] = useState<Role>(account.role);
  const save = useMutation({
    mutationFn: () =>
      api<Account>(`/users/${account.id}`, { method: "PATCH", json: { name: name.trim(), ...(role === account.role ? {} : { role }) } }),
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: KEYS.all });
      notify.done(t("saved", { email: account.email }));
      onOpenChange(false);
    },
    onError: shownInline,
  });
  return (
    <LayerDialog.Root open={open} onOpenChange={onOpenChange} dismissDisabled={save.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("editTitle")}</LayerDialog.Title>
        <LayerDialog.Description>{account.email}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            <Input label={t("name")} value={name} onChange={(e) => setName(e.target.value)} />
            <Select
              label={t("role")}
              description={self ? t("roleSelf") : role === account.role ? t(`roleHint_${role}`) : t("roleChange")}
              value={role}
              disabled={self}
              onValueChange={(next) => setRole(next as Role)}
              items={Object.fromEntries(ROLES.map((one) => [one, roleName(one)]))}
              className="w-full"
            />
            {save.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(save.error)} /> : null}
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary loading={save.isPending} disabled={!name.trim()} onClick={() => save.mutate()}>
            {t("save")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}

function ResetPassword({ account, open, onOpenChange }: { account: Account; open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useTranslations("users");
  const common = useTranslations("common");
  const notify = useNotify();
  const faultOf = useFault();
  const [password, setPassword] = useState("");
  const reset = useMutation({
    mutationFn: () => api<void>(`/users/${account.id}/password`, { method: "POST", json: { password } }),
    onSuccess: () => {
      notify.done(t("passwordSet", { email: account.email }), t("passwordSetHint"));
      onOpenChange(false);
    },
    onError: shownInline,
  });
  return (
    <LayerDialog.Root open={open} onOpenChange={onOpenChange} dismissDisabled={reset.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("resetTitle")}</LayerDialog.Title>
        <LayerDialog.Description>{t("resetLead", { email: account.email })}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            <PasswordField
              label={t("newPassword")}
              description={t("passwordHint", { count: PASSWORD_MIN })}
              autoComplete="new-password"
              minLength={PASSWORD_MIN}
              strength
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            {reset.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(reset.error)} /> : null}
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary loading={reset.isPending} disabled={password.length < PASSWORD_MIN} onClick={() => reset.mutate()}>
            {t("resetSubmit")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}

function LockAccount({ account, onClose }: { account: Account | null; onClose: () => void }) {
  const t = useTranslations("users");
  const common = useTranslations("common");
  const cache = useQueryClient();
  const notify = useNotify();
  const faultOf = useFault();
  const lock = useMutation({
    mutationFn: (one: Account) => api<Account>(`/users/${one.id}`, { method: "PATCH", json: { active: false } }),
    onSuccess: (one) => {
      void cache.invalidateQueries({ queryKey: KEYS.all });
      notify.done(t("locked", { email: one.email }));
      onClose();
    },
    onError: shownInline,
  });
  return (
    <LayerDialog.Alert
      open={account !== null}
      onOpenChange={(open) => {
        if (!open) {
          lock.reset();
          onClose();
        }
      }}
      dismissDisabled={lock.isPending}
    >
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("lockTitle", { email: account?.email ?? "" })}</LayerDialog.Title>
        <LayerDialog.Description>{t("lockWarn")}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-3">
            <p className="m-0 text-sm text-kumo-subtle">{t("lockBoards", { count: account?.deviceCount ?? 0 })}</p>
            {lock.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(lock.error)} /> : null}
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary variant="destructive" loading={lock.isPending} onClick={() => account && lock.mutate(account)}>
            {t("lock")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Alert>
  );
}

/** Every account, searched, filtered and paged by the api; ADMIN opens, edits, locks and resets them (KEHOACH 10.4, 10.12). */
export default function UsersPage() {
  return (
    <Suspense>
      <Accounts />
    </Suspense>
  );
}
