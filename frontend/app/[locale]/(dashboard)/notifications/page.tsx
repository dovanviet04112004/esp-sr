"use client";

import { Button } from "@cloudflare/kumo";
import { ArchiveIcon, ArrowCounterClockwiseIcon, CheckCircleIcon, ChecksIcon, EnvelopeOpenIcon, EnvelopeSimpleIcon } from "@phosphor-icons/react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { Suspense, useEffect, useMemo, useState } from "react";

import { NOTICE_CATEGORIES, NOTICE_LOOK, type Notice, type NoticeCategory } from "@/components/notifications/kinds";
import { useNoticeCounts, useReader } from "@/components/notifications/notice-list";
import {
  NoticeLine,
  useNoticeActions,
  useNoticeMarks,
  useNoticeResolve,
  useNoticeWords,
  type MarkAction,
  type NoticeFilter,
  type NoticeStatus,
} from "@/components/notifications/notice-row";
import { DataTable, type Column } from "@/components/tables/data-table";
import { FilterBar, useSettled } from "@/components/ui/filter-bar";
import { PageHeader } from "@/components/ui/page";
import { CountPill, StatePill } from "@/components/ui/pill";
import { useRouter } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { NOTICE_KEYS, type Page } from "@/lib/socket";
import { useUrlState } from "@/lib/url-state";

const STATUSES: NoticeStatus[] = ["action", "unread", "all", "archived"];
const kPage = 50;
const kStateWidthPx = 300;

const TAB_KEY: Record<NoticeStatus, "tabAction" | "tabUnread" | "tabAll" | "tabArchived"> = {
  action: "tabAction",
  unread: "tabUnread",
  all: "tabAll",
  archived: "tabArchived",
};

const EMPTY_KEY: Record<NoticeStatus, "emptyAction" | "emptyUnread" | "empty" | "emptyArchived"> = {
  action: "emptyAction",
  unread: "emptyUnread",
  all: "empty",
  archived: "emptyArchived",
};

// The groups an end user's kinds fall in: their boards and their recording work.
const USER_CATEGORIES: readonly NoticeCategory[] = ["BOARDS", "RECORDING"];

function queryOf(params: Record<string, string>): string {
  const held = Object.entries(params).filter(([, value]) => value !== "");
  return held.length ? `?${new URLSearchParams(held).toString()}` : "";
}

function Notifications() {
  const t = useTranslations("notices");
  const router = useRouter();
  const reader = useReader();
  const say = useNoticeWords();
  const counts = useNoticeCounts();
  const marks = useNoticeMarks();
  const resolve = useNoticeResolve();
  const actionsOf = useNoticeActions();
  const [url, setUrl] = useUrlState({ tab: "", q: "", category: "" });
  const [typed, setTyped] = useState(url.q);
  const settled = useSettled(typed.trim());
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    if (settled !== url.q) {
      setUrl({ q: settled });
    }
  }, [settled, url.q, setUrl]);

  const fallback: NoticeStatus = (counts.data?.action ?? 0) > 0 ? "action" : "all";
  const tab = (STATUSES as string[]).includes(url.tab) ? (url.tab as NoticeStatus) : fallback;
  const category = (NOTICE_CATEGORIES as readonly string[]).includes(url.category) ? (url.category as NoticeCategory) : "";
  const filter: NoticeFilter = useMemo(() => ({ status: tab, category, search: url.q }), [tab, category, url.q]);
  const filtering = url.q !== "" || category !== "";
  const offered = reader.role === "USER" ? USER_CATEGORIES : NOTICE_CATEGORIES;

  useEffect(() => setChosen(new Set()), [filter]);

  const notices = useInfiniteQuery({
    queryKey: NOTICE_KEYS.page(JSON.stringify(filter)),
    initialPageParam: "",
    queryFn: ({ pageParam }) =>
      api<Page<Notice>>(`/notifications${queryOf({ status: tab, category, search: url.q, take: String(kPage), cursor: pageParam })}`),
    getNextPageParam: (last) => last.next ?? undefined,
  });

  const loaded = notices.data?.pages.flatMap((one) => one.rows);
  const first = notices.data?.pages[0];
  // The count reaches rows of a whole tab not loaded yet; a filter narrows past what it counts.
  const unreadHere =
    (loaded ?? []).some((row) => row.readAt === null && row.leftAt === null) || (!filtering && (tab === "unread" || tab === "all") && (counts.data?.unread ?? 0) > 0);
  const counted = (status: NoticeStatus) => (status === "action" ? counts.data?.action : status === "unread" ? counts.data?.unread : undefined);

  function open(notice: Notice): void {
    if (notice.readAt === null) {
      marks.mutate({ action: "read", ids: [notice.id], quiet: true });
    }
    const where = NOTICE_LOOK[notice.kind].path(notice, reader);
    if (where !== null) {
      router.push(where);
    }
  }

  function markChosen(action: MarkAction, rows: Notice[]): void {
    marks.mutate({ action, ids: rows.map((row) => row.id) }, { onSuccess: () => setChosen(new Set()) });
  }

  const columns: Column<Notice>[] = [
    {
      id: "notice",
      header: t("colNotice"),
      cell: (row) => <NoticeLine notice={row} state="phone" />,
      card: (row) => say.sentence(row),
    },
    {
      id: "state",
      header: t("colState"),
      priority: 2,
      widthPx: kStateWidthPx,
      cell: (row) => {
        const where = say.state(row);
        return where ? (
          <StatePill tone={where.tone} className="max-w-full">
            <span title={where.label} className="truncate">
              {where.label}
            </span>
          </StatePill>
        ) : null;
      },
    },
  ];

  return (
    <>
      <PageHeader
        title={t("title")}
        description={t("pageLead")}
        actions={
          unreadHere ? (
            <Button icon={ChecksIcon} loading={marks.isPending && marks.variables?.ids === undefined} onClick={() => marks.mutate({ action: "read", filter })}>
              {t("markAll")}
            </Button>
          ) : undefined
        }
        tabs={STATUSES.map((status) => ({
          value: status,
          label: (
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              {t(TAB_KEY[status])}
              {counted(status) ? <CountPill>{counted(status)}</CountPill> : null}
            </span>
          ),
        }))}
        tab={tab}
        onTab={(next) => setUrl({ tab: next })}
      />
      <FilterBar
        search={{ value: typed, onChange: setTyped, placeholder: t("searchHint") }}
        filters={[
          {
            key: "category",
            label: t("category"),
            value: category,
            onChange: (next) => setUrl({ category: next }),
            items: { "": t("anyCategory"), ...Object.fromEntries(offered.map((one) => [one, t(`category${one}`)])) },
          },
        ]}
      />
      <DataTable
        id="notifications"
        columns={columns}
        cardLead="notice"
        rows={loaded}
        keyOf={(row) => row.id}
        pending={notices.isPending}
        failed={notices.isError}
        onRetry={() => void notices.refetch()}
        onRowClick={open}
        rowActions={actionsOf}
        empty={filtering ? t("noMatch") : t(EMPTY_KEY[tab])}
        emptyHint={filtering ? undefined : t(tab === "action" ? "emptyActionHint" : "emptyHint")}
        selectable
        chosen={chosen}
        onChosenChange={setChosen}
        bulk={(rows) => {
          const open = rows.filter((row) => row.item?.resolvable).map((row) => row.id);
          return (
            <>
              {open.length > 0 ? (
                <Button size="sm" variant="secondary" icon={CheckCircleIcon} loading={resolve.isPending} onClick={() => resolve.mutate(open, { onSuccess: () => setChosen(new Set()) })}>
                  {t("resolveMany", { count: open.length })}
                </Button>
              ) : null}
              <Button size="sm" variant="secondary" icon={EnvelopeOpenIcon} onClick={() => markChosen("read", rows)}>
                {t("markRead")}
              </Button>
              <Button size="sm" variant="secondary" icon={EnvelopeSimpleIcon} onClick={() => markChosen("unread", rows)}>
                {t("markUnread")}
              </Button>
              {tab === "archived" ? (
                <Button size="sm" variant="secondary" icon={ArrowCounterClockwiseIcon} onClick={() => markChosen("unarchive", rows)}>
                  {t("unarchive")}
                </Button>
              ) : (
                <Button size="sm" variant="secondary" icon={ArchiveIcon} onClick={() => markChosen("archive", rows)}>
                  {t("archive")}
                </Button>
              )}
            </>
          );
        }}
        paging={
          first
            ? {
                shown: loaded?.length ?? 0,
                total: first.total,
                exact: first.totalIsExact,
                onMore: notices.hasNextPage ? () => void notices.fetchNextPage() : undefined,
                loading: notices.isFetchingNextPage,
              }
            : undefined
        }
      />
    </>
  );
}

/** Every notice of the person reading, as face attendance's notifications page (KEHOACH 10.11). */
export default function NotificationsPage() {
  return (
    <Suspense>
      <Notifications />
    </Suspense>
  );
}
