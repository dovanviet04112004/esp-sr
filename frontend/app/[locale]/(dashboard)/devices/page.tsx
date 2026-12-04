"use client";

import { Button } from "@cloudflare/kumo";
import { ArrowSquareOutIcon, CheckIcon, PaperPlaneTiltIcon, PencilSimpleIcon, PlusIcon } from "@phosphor-icons/react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { Suspense, useEffect, useState } from "react";

import { SendSet, useCommandSets } from "@/components/commands/send-set";
import { AddDevices } from "@/components/devices/add-devices";
import { AcceptDevices, EditDevices } from "@/components/devices/owner-dialogs";
import { CHIP_NAME, DeviceCell, useDeviceColumns, useSeen } from "@/components/devices/shared";
import { DataTable, type RowAction } from "@/components/tables/data-table";
import { FilterBar, useSettled } from "@/components/ui/filter-bar";
import { AsideCard, PageHeader, PageLayout } from "@/components/ui/page";
import { StatePill } from "@/components/ui/pill";
import { Link, useRouter } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { useSession } from "@/lib/auth";
import { DEVICE_KEYS, useDeviceCounts, useLinkState, type DeviceRow, type Page } from "@/lib/socket";
import { useUrlState } from "@/lib/url-state";

const kPage = 50;
// The right column names a few boards and leaves the rest to the filter.
const kAsideRows = 5;
const DEFAULTS = { q: "", show: "", chip: "", commandSetId: "" };

function pageOf(filter: URLSearchParams, skip: number, take: number): Promise<Page<DeviceRow>> {
  const query = new URLSearchParams(filter);
  query.set("skip", String(skip));
  query.set("take", String(take));
  return api<Page<DeviceRow>>(`/devices?${query.toString()}`);
}

/** A few boards of one filter for the right column, read like the list itself. */
function useFew(show: string, enabled: boolean) {
  return useQuery({
    queryKey: DEVICE_KEYS.list(`aside:${show}`),
    enabled,
    queryFn: () => pageOf(new URLSearchParams({ show }), 0, kAsideRows),
  });
}

/** The boards somebody may see, searched, filtered and paged by the api (KEHOACH 10.6, 10.12). */
function DevicesList() {
  const t = useTranslations("devices");
  const router = useRouter();
  const { user } = useSession();
  const staff = user?.role !== "USER";
  const link = useLinkState();
  const seen = useSeen();
  const [url, setUrl] = useUrlState(DEFAULTS);
  const [typed, setTyped] = useState(url.q);
  const settled = useSettled(typed.trim());
  const [adding, setAdding] = useState(false);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [taking, setTaking] = useState<DeviceRow[] | null>(null);
  const [editing, setEditing] = useState<DeviceRow[] | null>(null);
  const [sendingTo, setSendingTo] = useState<string[] | null>(null);
  const sets = useCommandSets(staff);

  useEffect(() => {
    if (settled !== url.q) {
      setUrl({ q: settled });
    }
  }, [settled, url.q, setUrl]);

  const filter = new URLSearchParams();
  if (url.q) {
    filter.set("search", url.q);
  }
  if (url.show) {
    filter.set("show", url.show);
  }
  if (url.chip) {
    filter.set("chip", url.chip);
  }
  if (url.commandSetId) {
    filter.set("commandSetId", url.commandSetId);
  }
  const key = filter.toString();
  useEffect(() => setChosen(new Set()), [key]);

  const devices = useInfiniteQuery({
    queryKey: DEVICE_KEYS.list(key),
    initialPageParam: 0,
    queryFn: ({ pageParam }) => pageOf(new URLSearchParams(key), pageParam, kPage),
    getNextPageParam: (last, pages) => {
      const shown = pages.reduce((sum, one) => sum + one.rows.length, 0);
      return shown < last.total ? shown : undefined;
    },
  });
  const counts = useDeviceCounts();
  const waiting = useFew("pending", staff && (counts.data?.pending ?? 0) > 0);
  const offline = useFew("offline", (counts.data?.offline ?? 0) > 0);
  const columns = useDeviceColumns(staff);

  const rows = devices.data?.pages.flatMap((page) => page.rows);
  const first = devices.data?.pages[0];
  const tally = counts.data;
  const filtered = url.q !== "" || url.show !== "" || url.chip !== "" || url.commandSetId !== "";
  const onlyWaiting = url.show === "pending" && url.q === "" && url.chip === "";

  const actionsOf = (row: DeviceRow): RowAction[] =>
    row.status === "PENDING"
      ? [
          { key: "accept", label: t("acceptOne"), icon: CheckIcon, onSelect: () => setTaking([row]) },
          { key: "open", label: t("open"), icon: ArrowSquareOutIcon, onSelect: () => router.push(`/devices/${row.deviceId}`) },
        ]
      : [{ key: "edit", label: t("edit"), icon: PencilSimpleIcon, onSelect: () => setEditing([row]) }];

  return (
    <>
      <PageHeader
        title={t("title")}
        description={staff ? t("leadStaff") : t("lead")}
        meta={<StatePill tone={link === "live" ? "good" : "waiting"}>{link === "live" ? t("live") : t("reconnecting")}</StatePill>}
        actions={
          staff ? (
            <Button variant="primary" icon={PlusIcon} onClick={() => setAdding(true)}>
              {t("add")}
            </Button>
          ) : undefined
        }
      />

      <PageLayout
        aside={
          staff && waiting.data && waiting.data.total > 0 ? (
            <AsideCard title={t("waitingTitle", { count: waiting.data.total })}>
              <div className="flex flex-col gap-3">
                <BoardLinks rows={waiting.data.rows} seen={seen} />
                <Button variant="secondary" size="sm" icon={CheckIcon} className="self-start" onClick={() => setUrl({ show: "pending" })}>
                  {t("waitingPick")}
                </Button>
              </div>
            </AsideCard>
          ) : undefined
        }
        extra={
          offline.data && offline.data.total > 0 ? (
            <AsideCard title={t("offlineTitle")}>
              <div className="flex flex-col gap-3">
                <BoardLinks rows={offline.data.rows} seen={seen} />
                {offline.data.total > kAsideRows ? (
                  <Button variant="ghost" size="sm" className="self-start" onClick={() => setUrl({ show: "offline" })}>
                    {t("offlineAll", { count: offline.data.total })}
                  </Button>
                ) : null}
              </div>
            </AsideCard>
          ) : undefined
        }
      >
        <FilterBar
          search={{ value: typed, onChange: setTyped, placeholder: t("searchHint") }}
          filters={[
            {
              key: "show",
              label: t("colState"),
              value: url.show,
              onChange: (next) => setUrl({ show: next }),
              items: {
                "": t("showAll"),
                online: t("online"),
                offline: t("offline"),
                ...(staff ? { pending: t("statusPENDING") } : {}),
              },
              counts: tally ? { "": tally.all, online: tally.online, offline: tally.offline, pending: tally.pending } : undefined,
            },
            {
              key: "chip",
              label: t("chip"),
              value: url.chip,
              onChange: (next) => setUrl({ chip: next }),
              items: { "": t("chipAll"), ...CHIP_NAME },
              counts: tally ? { "": tally.all, ...tally.chips } : undefined,
            },
            ...(staff
              ? [
                  {
                    key: "set",
                    label: t("commandSet"),
                    value: url.commandSetId,
                    onChange: (next: string) => setUrl({ commandSetId: next }),
                    items: { "": t("setAll"), ...Object.fromEntries((sets.data?.rows ?? []).map((one) => [one.id, one.name])) },
                    searchable: true,
                  },
                ]
              : []),
          ]}
        />
        <DataTable
          id="devices"
          columns={columns}
          rows={rows}
          keyOf={(row) => row.deviceId}
          pending={devices.isPending}
          failed={devices.isError}
          onRetry={() => void devices.refetch()}
          empty={onlyWaiting ? t("pendingEmpty") : filtered ? t("noMatch") : t("empty")}
          emptyHint={onlyWaiting ? t("pendingEmptyHint") : filtered ? t("noMatchHint") : staff ? t("emptyHint") : t("emptyHintUser")}
          cardLead="device"
          cardTrailing="state"
          rowHref={(row) => `/devices/${row.deviceId}`}
          rowActions={staff ? actionsOf : undefined}
          selectable={staff}
          chosen={chosen}
          onChosenChange={setChosen}
          bulk={(picked) => {
            const pending = picked.filter((row) => row.status === "PENDING");
            const active = picked.filter((row) => row.status === "ACTIVE");
            return (
              <>
                {pending.length > 0 ? (
                  <Button variant="primary" icon={CheckIcon} onClick={() => setTaking(pending)}>
                    {t("accept", { count: pending.length })}
                  </Button>
                ) : null}
                {active.length > 0 ? (
                  <Button variant="secondary" icon={PaperPlaneTiltIcon} onClick={() => setSendingTo(active.map((row) => row.deviceId))}>
                    {t("sendSetMany", { count: active.length })}
                  </Button>
                ) : null}
                <Button variant="secondary" icon={PencilSimpleIcon} onClick={() => setEditing(picked)}>
                  {t("editMany", { count: picked.length })}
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
                  onMore: devices.hasNextPage ? () => void devices.fetchNextPage() : undefined,
                  loading: devices.isFetchingNextPage,
                }
              : undefined
          }
        />
      </PageLayout>

      {staff ? <AddDevices open={adding} onOpenChange={setAdding} /> : null}
      {staff ? (
        <AcceptDevices
          chosen={taking ?? []}
          open={taking !== null}
          onOpenChange={(open) => !open && setTaking(null)}
          onDone={() => setChosen(new Set())}
        />
      ) : null}
      {staff && sendingTo ? (
        <SendSet deviceIds={sendingTo} open onOpenChange={(open) => !open && setSendingTo(null)} onDone={() => setChosen(new Set())} />
      ) : null}
      {staff && editing ? (
        <EditDevices chosen={editing} open onOpenChange={(open) => !open && setEditing(null)} onDone={() => setChosen(new Set())} />
      ) : null}
    </>
  );
}

/** A few boards of the right column, each opening its own page. */
function BoardLinks({ rows, seen }: { rows: DeviceRow[]; seen: (at: string | null) => string }) {
  return (
    <ul className="-mx-2 -my-1 flex flex-col">
      {rows.map((row) => (
        <li key={row.deviceId}>
          <Link
            href={`/devices/${row.deviceId}`}
            className="flex min-h-11 items-center justify-between gap-3 rounded-md px-2 py-1.5 hover:bg-kumo-tint"
          >
            <DeviceCell row={row} />
            <span className="shrink-0 text-sm text-kumo-subtle">{seen(row.lastSeenAt)}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export default function DevicesPage() {
  return (
    <Suspense>
      <DevicesList />
    </Suspense>
  );
}
