"use client";

import { Empty, Loader } from "@cloudflare/kumo";
import { BellSimpleIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { ActionMenu, type RowAction } from "@/components/tables/data-table";
import { Failed } from "@/components/ui/failed";
import { Link } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { useSession } from "@/lib/auth";
import { cn } from "@/lib/cn";
import type { Role } from "@/lib/nav";
import { NOTICE_KEYS } from "@/lib/socket";
import { NOTICE_LOOK, type Notice, type Reader } from "./kinds";
import { NoticeLine, useNoticeMarks, type NoticeCounts, type NoticeStatus } from "./notice-row";

const kBellTake = 20;
const kPollMs = 60_000;

const EMPTY: Record<NoticeStatus, "emptyAction" | "emptyUnread" | "empty" | "emptyArchived"> = {
  action: "emptyAction",
  unread: "emptyUnread",
  all: "empty",
  archived: "emptyArchived",
};

/** Who reads, for the pages a notice may open. */
export function useReader(): Reader {
  const role = useSession().user?.role ?? null;
  return { role: role as Role | null };
}

/** The bell's three numbers, read again each minute and whenever the socket says a notice moved (KEHOACH 10.11). */
export function useNoticeCounts() {
  const signedIn = useSession().accessToken !== null;
  return useQuery({
    queryKey: NOTICE_KEYS.counts,
    enabled: signedIn,
    refetchInterval: kPollMs,
    queryFn: () => api<NoticeCounts>("/notifications/counts"),
  });
}

/** A notice row: a link where a page says more, otherwise a button that only marks it read. */
function Opener({ notice, onRead, onGo, children }: { notice: Notice; onRead: () => void; onGo: () => void; children: ReactNode }) {
  const look = "flex min-h-11 min-w-0 flex-1 items-start rounded-md px-2.5 py-2 text-start text-base hover:bg-kumo-tint";
  const reader = useReader();
  const where = NOTICE_LOOK[notice.kind].path(notice, reader);
  if (where === null) {
    return (
      <button type="button" className={look} onClick={onRead}>
        {children}
      </button>
    );
  }
  return (
    <Link
      href={where}
      className={look}
      onClick={() => {
        onRead();
        onGo();
      }}
    >
      {children}
    </Link>
  );
}

/** The bell's rows of one tab, newest first, one query for the list and its footer. */
export function useBellNotices(status: NoticeStatus, enabled = true) {
  return useQuery({
    queryKey: NOTICE_KEYS.bell(status),
    enabled,
    queryFn: async () => (await api<{ rows: Notice[] }>(`/notifications?status=${status}&take=${kBellTake}`)).rows,
  });
}

/** The bell's rows for one tab, newest first. */
export function NoticeList({ status, onGo, actionsOf }: { status: NoticeStatus; onGo: () => void; actionsOf: (notice: Notice) => RowAction[] }) {
  const t = useTranslations("notices");
  const marks = useNoticeMarks();
  const notices = useBellNotices(status);

  if (notices.isPending) {
    return (
      <div className="grid place-items-center py-8">
        <Loader />
      </div>
    );
  }
  if (notices.isError) {
    return (
      <div className="p-4">
        <Failed onRetry={() => void notices.refetch()} />
      </div>
    );
  }
  if (notices.data.length === 0) {
    return <Empty size="sm" icon={<BellSimpleIcon size={32} className="text-kumo-inactive" />} title={t(EMPTY[status])} />;
  }
  return (
    <ul className="m-0 flex max-h-[min(28rem,60dvh)] list-none flex-col overflow-y-auto p-1.5">
      {notices.data.map((notice) => (
        <li key={notice.id} className={cn("flex items-start gap-1 rounded-md", notice.readAt === null && notice.leftAt === null && "bg-kumo-elevated")}>
          <Opener notice={notice} onRead={() => notice.readAt === null && marks.mutate({ action: "read", ids: [notice.id], quiet: true })} onGo={onGo}>
            <NoticeLine notice={notice} />
          </Opener>
          <span className="pt-1.5 pe-1">
            <ActionMenu actions={actionsOf(notice)} label={t("rowMenu")} />
          </span>
        </li>
      ))}
    </ul>
  );
}
