"use client";

import { Empty, Loader } from "@cloudflare/kumo";
import { BellSimpleIcon } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useFormatter, useNow, useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { useClassName } from "@/components/captures/shared";
import type { RuleTrigger } from "@/components/rules/shared";
import { useNotify } from "@/components/ui/notify";
import { Failed } from "@/components/ui/failed";
import { Link } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { useSession } from "@/lib/auth";
import { cn } from "@/lib/cn";
import { NOTICE_KEYS } from "@/lib/socket";

const kBellTake = 20;
const kPollMs = 60_000;
const PERCENT = 100;

export const NOTICE_TABS = ["todo", "unread", "all"] as const;
export type NoticeTab = (typeof NOTICE_TABS)[number];

export interface Notice {
  id: string;
  kind: "RULE" | "SAMPLE_REQUEST";
  level: "INFO" | "TODO";
  rule: { id: string; name: string; trigger: RuleTrigger } | null;
  device: { deviceId: string; name: string | null } | null;
  detail: Record<string, unknown>;
  readAt: string | null;
  doneAt: string | null;
  createdAt: string;
}

export interface NoticeCounts {
  unread: number;
  todo: number;
}

/** Where a notice leads: the capture it saw, the job that failed, the review queue, or its board. */
export function noticeHref(notice: Notice): string | null {
  const { detail, device } = notice;
  if (typeof detail.captureId === "string") {
    return `/captures/${detail.captureId}`;
  }
  if (typeof detail.jobId === "string") {
    return `/jobs/${detail.jobId}`;
  }
  if (notice.rule?.trigger === "SAMPLES_WAITING") {
    return "/samples/review";
  }
  return device ? `/devices/${device.deviceId}` : null;
}

/** A notice as one sentence, its board and numbers in place (KEHOACH 10.11); the api stores no prose. */
export function useNoticeLine(): (notice: Notice) => string {
  const t = useTranslations("notices");
  const format = useFormatter();
  const className = useClassName();
  return (notice) => {
    const { detail } = notice;
    const board = notice.device ? (notice.device.name ?? notice.device.deviceId) : "";
    const time = (at: unknown) => (typeof at === "string" ? format.dateTime(new Date(at), { dateStyle: "short", timeStyle: "short" }) : "—");
    if (notice.kind === "SAMPLE_REQUEST") {
      return typeof detail.perPerson === "number"
        ? t("line_SAMPLE_REQUEST_WORK", { board, perPerson: detail.perPerson })
        : t("line_SAMPLE_REQUEST", { board, people: Number(detail.people ?? 0), phrases: Number(detail.phrases ?? 0) });
    }
    if (!notice.rule) {
      return t("ruleGone", { board });
    }
    return t(`line_${notice.rule.trigger}`, {
      board,
      minutes: Number(detail.minutes ?? 0),
      since: time(detail.lastSeenAt),
      satellites: Number(detail.satellites ?? 0),
      tempC: format.number(Number(detail.tempC ?? 0), { maximumFractionDigits: 1 }),
      celsius: Number(detail.celsius ?? 0),
      channel: Number(detail.channel ?? 0),
      valueMv: Number(detail.valueMv ?? 0),
      mv: Number(detail.mv ?? 0),
      at: String(detail.at ?? ""),
      distanceM: Number(detail.distanceM ?? 0),
      className: className(String(detail.className ?? "")),
      score: format.number(Number(detail.score ?? 0) * PERCENT, { maximumFractionDigits: 0 }),
      goal: String(detail.goal ?? ""),
      reason: String(detail.reason ?? "—"),
      count: Number(detail.count ?? 0),
      hours: Number(detail.hours ?? 0),
      day: typeof detail.day === "string" ? format.dateTime(new Date(`${detail.day}T00:00:00`), { dateStyle: "short" }) : "",
      total: Number(detail.total ?? 0),
      minKib: Number(detail.minKib ?? 0),
      kib: Number(detail.kib ?? 0),
      rssiDbm: Number(detail.rssiDbm ?? 0),
      dbm: Number(detail.dbm ?? 0),
      result: String(detail.result ?? ""),
      fw: String(detail.fw ?? ""),
    });
  };
}

/** The unread count and open TODOs for the bell, read again each minute and whenever a socket says one came. */
export function useNoticeCounts() {
  const signedIn = useSession().accessToken !== null;
  return useQuery({
    queryKey: NOTICE_KEYS.counts,
    enabled: signedIn,
    refetchInterval: kPollMs,
    queryFn: () => api<NoticeCounts>("/notifications/counts"),
  });
}

/** Read one, read all, or finish a TODO; each answer is the new counts, so the bell moves at once. */
export function useNoticeMarks() {
  const cache = useQueryClient();
  const notify = useNotify();
  const settle = (counts: NoticeCounts) => {
    cache.setQueryData(NOTICE_KEYS.counts, counts);
    void cache.invalidateQueries({ queryKey: NOTICE_KEYS.all });
  };
  return {
    read: useMutation({
      mutationFn: (id: string) => api<NoticeCounts>(`/notifications/${id}/read`, { method: "POST" }),
      onSuccess: settle,
      onError: notify.failed,
    }),
    readAll: useMutation({
      mutationFn: () => api<NoticeCounts>("/notifications/read-all", { method: "POST" }),
      onSuccess: settle,
      onError: notify.failed,
    }),
    done: useMutation({
      mutationFn: (id: string) => api<NoticeCounts>(`/notifications/${id}/done`, { method: "POST" }),
      onSuccess: settle,
      onError: notify.failed,
    }),
  };
}

/** A notice's sentence over its rule's name and how long ago, bold while unread. */
export function NoticeLine({ notice }: { notice: Notice }) {
  const t = useTranslations("notices");
  const format = useFormatter();
  const now = useNow({ updateInterval: kPollMs });
  const line = useNoticeLine();
  const unread = notice.readAt === null;
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <span className={cn("text-pretty", unread && "font-medium")}>{line(notice)}</span>
      <span className="truncate text-sm text-kumo-subtle">
        {[
          notice.rule?.name,
          format.relativeTime(new Date(notice.createdAt), now),
          notice.level === "TODO" && notice.doneAt === null ? t("todoOpen") : null,
        ]
          .filter(Boolean)
          .join(" · ")}
      </span>
    </span>
  );
}

function Opener({ notice, onRead, onGo, children }: { notice: Notice; onRead: () => void; onGo: () => void; children: ReactNode }) {
  const look = "flex min-h-11 min-w-0 flex-1 items-start rounded-md px-2.5 py-2 text-start hover:bg-kumo-tint";
  const where = noticeHref(notice);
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

/** The bell's rows of one tab, newest first. */
export function NoticeList({ tab, onGo }: { tab: NoticeTab; onGo: () => void }) {
  const t = useTranslations("notices");
  const marks = useNoticeMarks();
  const notices = useQuery({
    queryKey: [...NOTICE_KEYS.list(tab), "bell"],
    queryFn: async () => (await api<{ rows: Notice[] }>(`/notifications?tab=${tab}&take=${kBellTake}`)).rows,
  });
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
    return <Empty size="sm" icon={<BellSimpleIcon size={32} className="text-kumo-inactive" />} title={t(`empty_${tab}`)} />;
  }
  return (
    <ul className="m-0 flex max-h-[min(28rem,60dvh)] list-none flex-col overflow-y-auto p-1.5">
      {notices.data.map((notice) => (
        <li key={notice.id} className={cn("flex items-start gap-1 rounded-md", notice.readAt === null && "bg-kumo-elevated")}>
          <Opener notice={notice} onRead={() => notice.readAt === null && marks.read.mutate(notice.id)} onGo={onGo}>
            <NoticeLine notice={notice} />
          </Opener>
          {notice.level === "TODO" && notice.doneAt === null ? (
            <button
              type="button"
              className="mt-1.5 me-1 shrink-0 rounded-md px-2 py-1 text-sm text-kumo-link hover:bg-kumo-tint"
              onClick={() => marks.done.mutate(notice.id)}
            >
              {t("done")}
            </button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
