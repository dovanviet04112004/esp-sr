"use client";

import { Button } from "@cloudflare/kumo";
import { ArrowSquareOutIcon, CheckIcon, PlusIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";

import { AddDevices } from "@/components/devices/add-devices";
import { AcceptDevices } from "@/components/devices/owner-dialogs";
import { CHIP_NAME, CHIPS, DeviceCell, useDeviceColumns, useSeen } from "@/components/devices/shared";
import { DataTable, type RowAction } from "@/components/tables/data-table";
import { FilterBar } from "@/components/ui/filter-bar";
import { AsideCard, PageHeader, PageLayout } from "@/components/ui/page";
import { StatePill } from "@/components/ui/pill";
import { Link, useRouter } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { useSession } from "@/lib/auth";
import { fold } from "@/lib/format";
import { DEVICE_KEYS, useLinkState, usePendingDevices, type DeviceRow } from "@/lib/socket";

type Show = "" | "online" | "offline" | "pending";

const SHOWN: Record<Exclude<Show, "">, (row: DeviceRow) => boolean> = {
  online: (row) => row.status === "ACTIVE" && row.online,
  offline: (row) => row.status === "ACTIVE" && !row.online,
  pending: (row) => row.status === "PENDING",
};
// The right column names a few boards and leaves the rest to the filter.
const kAsideRows = 5;

function matches(row: DeviceRow, typed: string): boolean {
  return [row.deviceId, row.name, row.owner?.name, row.owner?.email].some((one) => one && fold(one).includes(typed));
}

function countBy<K extends string>(rows: DeviceRow[], keys: readonly K[], test: (row: DeviceRow, key: K) => boolean): Record<K, number> {
  return Object.fromEntries(keys.map((key) => [key, rows.filter((row) => test(row, key)).length])) as Record<K, number>;
}

/** The boards somebody may see, the waiting ones under their own filter, kept current by the socket (KEHOACH 10.6, 10.12). */
export default function DevicesPage() {
  const t = useTranslations("devices");
  const router = useRouter();
  const { user } = useSession();
  const staff = user?.role !== "USER";
  const link = useLinkState();
  const seen = useSeen();
  const [adding, setAdding] = useState(false);
  const [typed, setTyped] = useState("");
  const [show, setShow] = useState<Show>("");
  const [chip, setChip] = useState("");
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [taking, setTaking] = useState<DeviceRow[] | null>(null);
  const active = useQuery({ queryKey: DEVICE_KEYS.list, queryFn: () => api<DeviceRow[]>("/devices") });
  const waiting = usePendingDevices(staff);
  const columns = useDeviceColumns(staff);

  const all = useMemo(() => [...(active.data ?? []), ...(waiting.data ?? [])], [active.data, waiting.data]);
  const searched = useMemo(() => {
    const folded = fold(typed.trim());
    return folded ? all.filter((row) => matches(row, folded)) : all;
  }, [all, typed]);
  const ofChip = chip ? searched.filter((row) => row.chip === chip) : searched;
  const rows = show ? ofChip.filter(SHOWN[show]) : ofChip;
  const showCounts = { "": ofChip.length, ...countBy(ofChip, ["online", "offline", "pending"] as const, (row, key) => SHOWN[key](row)) };
  const shownByShow = show ? searched.filter(SHOWN[show]) : searched;
  const chipCounts = { "": shownByShow.length, ...countBy(shownByShow, CHIPS, (row, key) => row.chip === key) };

  const pending = waiting.data ?? [];
  const offline = (active.data ?? [])
    .filter((row) => !row.online)
    .sort((a, b) => (a.lastSeenAt ?? "").localeCompare(b.lastSeenAt ?? ""))
    .slice(0, kAsideRows);
  const picking = staff && show === "pending";
  const filtered = typed.trim() !== "" || show !== "" || chip !== "";
  const onlyWaiting = show === "pending" && typed.trim() === "" && chip === "";

  const actionsOf = (row: DeviceRow): RowAction[] =>
    row.status === "PENDING" && staff
      ? [
          { key: "accept", label: t("acceptOne"), icon: CheckIcon, onSelect: () => setTaking([row]) },
          { key: "open", label: t("open"), icon: ArrowSquareOutIcon, onSelect: () => router.push(`/devices/${row.deviceId}`) },
        ]
      : [];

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
          staff && pending.length > 0 ? (
            <AsideCard title={t("waitingTitle", { count: pending.length })}>
              <div className="flex flex-col gap-3">
                <BoardLinks rows={pending.slice(0, kAsideRows)} seen={seen} />
                <Button variant="secondary" size="sm" icon={CheckIcon} className="self-start" onClick={() => setShow("pending")}>
                  {t("waitingPick")}
                </Button>
              </div>
            </AsideCard>
          ) : undefined
        }
        extra={
          offline.length > 0 ? (
            <AsideCard title={t("offlineTitle")}>
              <BoardLinks rows={offline} seen={seen} />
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
              value: show,
              onChange: (next) => {
                setShow(next as Show);
                setChosen(new Set());
              },
              items: {
                "": t("showAll"),
                online: t("online"),
                offline: t("offline"),
                ...(staff ? { pending: t("statusPENDING") } : {}),
              },
              counts: showCounts,
            },
            {
              key: "chip",
              label: t("chip"),
              value: chip,
              onChange: setChip,
              items: { "": t("chipAll"), ...CHIP_NAME },
              counts: chipCounts,
            },
          ]}
        />
        <DataTable
          id="devices"
          columns={columns}
          rows={active.data ? rows : undefined}
          keyOf={(row) => row.deviceId}
          pending={active.isPending}
          failed={active.isError || waiting.isError}
          onRetry={() => {
            void active.refetch();
            void waiting.refetch();
          }}
          empty={onlyWaiting ? t("pendingEmpty") : filtered ? t("noMatch") : t("empty")}
          emptyHint={onlyWaiting ? t("pendingEmptyHint") : filtered ? t("noMatchHint") : staff ? t("emptyHint") : t("emptyHintUser")}
          cardLead="device"
          cardTrailing="state"
          rowHref={(row) => `/devices/${row.deviceId}`}
          rowActions={staff ? actionsOf : undefined}
          selectable={picking}
          chosen={picking ? chosen : undefined}
          onChosenChange={picking ? setChosen : undefined}
          bulk={
            picking
              ? (picked) => (
                  <Button variant="primary" icon={CheckIcon} onClick={() => setTaking(picked)}>
                    {t("accept", { count: picked.length })}
                  </Button>
                )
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
