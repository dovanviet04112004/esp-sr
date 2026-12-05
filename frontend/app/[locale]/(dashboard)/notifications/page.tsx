"use client";

import { Button } from "@cloudflare/kumo";
import { CheckIcon, ChecksIcon, EnvelopeOpenIcon } from "@phosphor-icons/react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import { Suspense, useState } from "react";

import {
  NOTICE_TABS,
  NoticeLine,
  noticeHref,
  useNoticeCounts,
  useNoticeMarks,
  type Notice,
  type NoticeTab,
} from "@/components/notifications/notice-list";
import { BatchButton } from "@/components/tables/batch";
import { DataTable, type Column, type RowAction } from "@/components/tables/data-table";
import { PageHeader } from "@/components/ui/page";
import { useRouter } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { NOTICE_KEYS, type Page } from "@/lib/socket";
import { useUrlState } from "@/lib/url-state";

const kPage = 50;

function Notifications() {
  const t = useTranslations("notices");
  const format = useFormatter();
  const router = useRouter();
  const counts = useNoticeCounts();
  const marks = useNoticeMarks();
  const [url, setUrl] = useUrlState({ tab: "" });
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const fallback: NoticeTab = (counts.data?.todo ?? 0) > 0 ? "todo" : "all";
  const tab = (NOTICE_TABS as readonly string[]).includes(url.tab) ? (url.tab as NoticeTab) : fallback;
  const notices = useInfiniteQuery({
    queryKey: NOTICE_KEYS.list(tab),
    initialPageParam: 0,
    queryFn: ({ pageParam }) => api<Page<Notice>>(`/notifications?tab=${tab}&skip=${pageParam}&take=${kPage}`),
    getNextPageParam: (last, pages) => {
      const shown = pages.reduce((sum, one) => sum + one.rows.length, 0);
      return shown < last.total ? shown : undefined;
    },
  });
  const rows = notices.data?.pages.flatMap((page) => page.rows);
  const first = notices.data?.pages[0];
  const counted = (one: NoticeTab) => (one === "todo" ? counts.data?.todo : one === "unread" ? counts.data?.unread : undefined);

  const columns: Column<Notice>[] = [
    { id: "notice", header: t("notice"), priority: 1, card: (row) => row.rule?.name ?? "", cell: (row) => <NoticeLine notice={row} /> },
    {
      id: "board",
      header: t("board"),
      priority: 2,
      cell: (row) =>
        row.device ? (
          <span className="whitespace-nowrap">{row.device.name ?? row.device.deviceId}</span>
        ) : (
          <span className="text-kumo-subtle">—</span>
        ),
    },
    {
      id: "at",
      header: t("at"),
      priority: 3,
      cell: (row) => (
        <span className="whitespace-nowrap tabular-nums">{format.dateTime(new Date(row.createdAt), { dateStyle: "short", timeStyle: "short" })}</span>
      ),
    },
  ];
  const actionsOf = (row: Notice): RowAction[] => [
    ...(row.level === "TODO" && row.doneAt === null
      ? [{ key: "done", label: t("done"), icon: CheckIcon, onSelect: () => marks.done.mutate(row.id) }]
      : []),
    ...(row.readAt === null ? [{ key: "read", label: t("markRead"), icon: EnvelopeOpenIcon, onSelect: () => marks.read.mutate(row.id) }] : []),
  ];

  return (
    <>
      <PageHeader
        title={t("title")}
        description={t("lead")}
        actions={
          (counts.data?.unread ?? 0) > 0 ? (
            <Button variant="secondary" icon={ChecksIcon} loading={marks.readAll.isPending} onClick={() => marks.readAll.mutate()}>
              {t("readAll")}
            </Button>
          ) : undefined
        }
        tabs={NOTICE_TABS.map((one) => ({
          value: one,
          label: counted(one) ? `${t(`tab_${one}`)} ${format.number(counted(one) ?? 0)}` : t(`tab_${one}`),
        }))}
        tab={tab}
        onTab={(next) => setUrl({ tab: next })}
      />
      <DataTable
        id="notifications"
        columns={columns}
        rows={rows}
        keyOf={(row) => row.id}
        pending={notices.isPending}
        failed={notices.isError}
        onRetry={() => void notices.refetch()}
        empty={t(`empty_${tab}`)}
        emptyHint={t("emptyHint")}
        cardLead="notice"
        onRowClick={(row) => {
          if (row.readAt === null) {
            marks.read.mutate(row.id);
          }
          const where = noticeHref(row);
          if (where) {
            router.push(where);
          }
        }}
        rowActions={actionsOf}
        selectable
        chosen={chosen}
        onChosenChange={setChosen}
        bulk={(picked) => {
          const todo = picked.filter((row) => row.level === "TODO" && row.doneAt === null).map((row) => row.id);
          const unread = picked.filter((row) => row.readAt === null).map((row) => row.id);
          const done = () => setChosen(new Set());
          return (
            <>
              {todo.length > 0 ? (
                <BatchButton
                  path="/notifications/done-many"
                  ids={todo}
                  icon={CheckIcon}
                  label={t("doneMany", { count: todo.length })}
                  invalidate={[NOTICE_KEYS.all]}
                  said={(count) => t("doneManyDone", { count })}
                  onDone={done}
                />
              ) : null}
              {unread.length > 0 ? (
                <BatchButton
                  path="/notifications/read-many"
                  ids={unread}
                  icon={EnvelopeOpenIcon}
                  label={t("readMany", { count: unread.length })}
                  invalidate={[NOTICE_KEYS.all]}
                  said={(count) => t("readManyDone", { count })}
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
                onMore: notices.hasNextPage ? () => void notices.fetchNextPage() : undefined,
                loading: notices.isFetchingNextPage,
              }
            : undefined
        }
      />
    </>
  );
}

/** Every notice of the person reading, in the bell's three tabs (KEHOACH 10.11). */
export default function NotificationsPage() {
  return (
    <Suspense>
      <Notifications />
    </Suspense>
  );
}
