"use client";

import { Button } from "@cloudflare/kumo";
import {
  ArrowSquareOutIcon,
  CheckCircleIcon,
  CheckIcon,
  FolderMinusIcon,
  FolderPlusIcon,
  PaperPlaneTiltIcon,
  PencilSimpleIcon,
  PlusIcon,
} from "@phosphor-icons/react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { Suspense, useEffect, useState, type ReactNode } from "react";

import { SendSet, useCommandSets } from "@/components/commands/send-set";
import { AddDevices } from "@/components/devices/add-devices";
import { AddToGroup, GroupCard, useDropFromGroup, useGroups } from "@/components/devices/group-dialogs";
import { AcceptDevices, EditDevices } from "@/components/devices/owner-dialogs";
import { BoardLinks, CHIP_NAME, useDeviceColumns } from "@/components/devices/shared";
import { DataTable, type RowAction } from "@/components/tables/data-table";
import { FilterBar, useSettled } from "@/components/ui/filter-bar";
import { LatestReleasesCard } from "@/components/releases/rollout";
import { AsideCard, PageHeader, PageLayout } from "@/components/ui/page";
import { StatePill, type Tone } from "@/components/ui/pill";
import { SkeletonLine } from "@/components/ui/skeleton";
import { useRouter } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { useSession } from "@/lib/auth";
import { DEVICE_KEYS, FEW_DEVICES, useDeviceCounts, useFewDevices, useLinkState, type DeviceRow, type LinkState, type Page } from "@/lib/socket";
import { useUrlState } from "@/lib/url-state";

const kPage = 50;
const DEFAULTS = { q: "", show: "", project: "", chip: "", commandSetId: "", group: "" };
const LINK_TONE: Record<LinkState, Tone> = { connecting: "idle", live: "good", down: "waiting" };

function pageOf(filter: URLSearchParams, skip: number, take: number): Promise<Page<DeviceRow>> {
  const query = new URLSearchParams(filter);
  query.set("skip", String(skip));
  query.set("take", String(take));
  return api<Page<DeviceRow>>(`/devices?${query.toString()}`);
}

/** The boards somebody may see, searched, filtered and paged by the api (KEHOACH 10.6, 10.12). */
function DevicesList() {
  const t = useTranslations("devices");
  const router = useRouter();
  const { user } = useSession();
  const staff = user?.role !== "USER";
  const link = useLinkState();
  const [url, setUrl] = useUrlState(DEFAULTS);
  const [typed, setTyped] = useState(url.q);
  const settled = useSettled(typed.trim());
  const [adding, setAdding] = useState(false);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [taking, setTaking] = useState<DeviceRow[] | null>(null);
  const [editing, setEditing] = useState<DeviceRow[] | null>(null);
  const [sendingTo, setSendingTo] = useState<string[] | null>(null);
  const [grouping, setGrouping] = useState<string[] | null>(null);
  const sets = useCommandSets(staff);
  const groups = useGroups(staff);
  const group = groups.data?.find((one) => one.id === url.group);
  const drop = useDropFromGroup(group, () => setChosen(new Set()));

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
  if (url.project) {
    filter.set("project", url.project);
  }
  if (url.chip) {
    filter.set("chip", url.chip);
  }
  if (url.commandSetId) {
    filter.set("commandSetId", url.commandSetId);
  }
  if (url.group) {
    filter.set("group", url.group);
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
  const waiting = useFewDevices("pending", staff);
  const offline = useFewDevices("offline");
  const columns = useDeviceColumns(staff);

  const rows = devices.data?.pages.flatMap((page) => page.rows);
  const first = devices.data?.pages[0];
  const tally = counts.data;
  const filtered = url.q !== "" || url.show !== "" || url.project !== "" || url.chip !== "" || url.commandSetId !== "" || url.group !== "";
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
        meta={<StatePill tone={LINK_TONE[link]}>{t(`link_${link}`)}</StatePill>}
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
          staff ? (
            <>
              {group ? <GroupCard group={group} onGone={() => setUrl({ group: "" })} /> : null}
              <AsideCard title={waiting.data && waiting.data.total > 0 ? t("waitingTitle", { count: waiting.data.total }) : t("statusPENDING")}>
                <Few held={waiting.data} clear={t("waitingNone")}>
                  <Button variant="secondary" size="sm" icon={CheckIcon} className="self-start" onClick={() => setUrl({ show: "pending" })}>
                    {t("waitingPick")}
                  </Button>
                </Few>
              </AsideCard>
              <LatestReleasesCard group={group} />
            </>
          ) : undefined
        }
        extra={
          <AsideCard title={t("offlineTitle")}>
            <Few held={offline.data} clear={t("offlineNone")}>
              {offline.data && offline.data.total > FEW_DEVICES ? (
                <Button variant="ghost" size="sm" className="self-start" onClick={() => setUrl({ show: "offline" })}>
                  {t("offlineAll", { count: offline.data.total })}
                </Button>
              ) : null}
            </Few>
          </AsideCard>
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
                ...(staff ? { pending: t("statusPENDING"), update: t("showUpdate") } : {}),
              },
              counts: tally ? { "": tally.all, online: tally.online, offline: tally.offline, pending: tally.pending, update: tally.update } : undefined,
            },
            ...(staff
              ? [
                  {
                    key: "project",
                    label: t("project"),
                    value: url.project,
                    onChange: (next: string) => setUrl({ project: next }),
                    items: { "": t("projectAll"), ...Object.fromEntries((tally?.projects ?? []).map((one) => [one.id, one.name])) },
                    counts: tally ? { "": tally.all, ...Object.fromEntries(tally.projects.map((one) => [one.id, one.count])) } : undefined,
                    searchable: true,
                  },
                  {
                    key: "chip",
                    label: t("chip"),
                    value: url.chip,
                    onChange: (next: string) => setUrl({ chip: next }),
                    items: { "": t("chipAll"), ...CHIP_NAME },
                    counts: tally ? { "": tally.all, ...tally.chips } : undefined,
                  },
                  {
                    key: "set",
                    label: t("commandSet"),
                    value: url.commandSetId,
                    onChange: (next: string) => setUrl({ commandSetId: next }),
                    items: { "": t("setAll"), ...Object.fromEntries((sets.data?.rows ?? []).map((one) => [one.id, one.name])) },
                    searchable: true,
                  },
                  {
                    key: "group",
                    label: t("group"),
                    value: url.group,
                    onChange: (next: string) => setUrl({ group: next }),
                    items: { "": t("groupAll"), ...Object.fromEntries((groups.data ?? []).map((one) => [one.id, one.name])) },
                    counts: groups.data ? Object.fromEntries(groups.data.map((one) => [one.id, one.boards])) : undefined,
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
                <Button variant="secondary" icon={FolderPlusIcon} onClick={() => setGrouping(picked.map((row) => row.deviceId))}>
                  {t("groupAddMany", { count: picked.length })}
                </Button>
                {group ? (
                  <Button
                    variant="secondary"
                    icon={FolderMinusIcon}
                    loading={drop.isPending}
                    onClick={() => drop.mutate(picked.map((row) => row.deviceId))}
                  >
                    {t("groupDropMany", { count: picked.length, name: group.name })}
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
      {staff && grouping ? <AddToGroup deviceIds={grouping} onClose={() => setGrouping(null)} onDone={() => setChosen(new Set())} /> : null}
      {staff && editing ? (
        <EditDevices chosen={editing} open onOpenChange={(open) => !open && setEditing(null)} onDone={() => setChosen(new Set())} />
      ) : null}
    </>
  );
}

/** A card of the right column from its first frame: skeleton while it loads, the boards, or one line when none waits. */
function Few({ held, clear, children }: { held: Page<DeviceRow> | undefined; clear: string; children?: ReactNode }) {
  if (!held) {
    return (
      <div className="flex flex-col gap-3">
        {Array.from({ length: 2 }, (_, at) => (
          <SkeletonLine key={at} minWidth={45} maxWidth={85} />
        ))}
      </div>
    );
  }
  if (held.total === 0) {
    return (
      <p className="m-0 flex items-center gap-2.5 text-kumo-subtle">
        <CheckCircleIcon size={18} weight="fill" className="shrink-0 text-kumo-success" aria-hidden />
        {clear}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <BoardLinks rows={held.rows} />
      {children}
    </div>
  );
}

export default function DevicesPage() {
  return (
    <Suspense>
      <DevicesList />
    </Suspense>
  );
}
