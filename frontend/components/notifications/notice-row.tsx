"use client";

import { ArchiveIcon, ArrowCounterClockwiseIcon, CheckCircleIcon, EnvelopeOpenIcon, EnvelopeSimpleIcon } from "@phosphor-icons/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useFormatter, useNow, useTranslations } from "next-intl";

import type { RowAction } from "@/components/tables/data-table";
import { useNotify } from "@/components/ui/notify";
import { useRolloutStateName } from "@/components/releases/shared";
import { StatePill, type Tone } from "@/components/ui/pill";
import { api } from "@/lib/api";
import { useSession } from "@/lib/auth";
import { cn } from "@/lib/cn";
import { NOTICE_KEYS } from "@/lib/socket";
import { NOTICE_LOOK, type Notice, type NoticeCategory } from "./kinds";

export type NoticeStatus = "action" | "unread" | "all" | "archived";

export type MarkAction = "read" | "unread" | "archive" | "unarchive";

/** What a list narrows by; every field narrows, none widens. */
export interface NoticeFilter {
  status?: NoticeStatus;
  category?: NoticeCategory | "";
  search?: string;
}

export interface NoticeCounts {
  unread: number;
  action: number;
  critical: number;
}

// Relative times need an instant to count from, or the server and the browser each pick their own.
const kTickMs = 60_000;
const kDayMs = 86_400_000;
const kMiBPerGiB = 1024;

function counted(notice: Notice, name: string): number {
  const value = notice.facts[name];
  return typeof value === "number" ? value : 0;
}

function texted(notice: Notice, name: string): string {
  const value = notice.facts[name];
  return typeof value === "string" ? value : "";
}

/** The words of one notice: what happened, the detail under it, and where its work stands. */
export function useNoticeWords() {
  const t = useTranslations("notices");
  const devices = useTranslations("devices");
  const rollouts = useTranslations("rollouts");
  const releases = useTranslations("releases");
  const system = useTranslations("system");
  const stateName = useRolloutStateName();
  const format = useFormatter();
  const now = useNow({ updateInterval: kTickMs });
  const userId = useSession().user?.id ?? null;

  const time = (iso: string) => {
    const at = new Date(iso);
    const today = at.toDateString() === now.toDateString();
    return format.dateTime(at, today ? { hour: "2-digit", minute: "2-digit" } : { day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" });
  };
  const gib = (mib: number) => format.number(mib / kMiBPerGiB, { style: "unit", unit: "gigabyte", maximumFractionDigits: 1 });
  const board = (notice: Notice) => (notice.subject && !notice.subject.hidden && notice.subject.name ? notice.subject.name : t("someBoard"));
  // A code the catalogue does not know yet reads as itself, never as a missing-message error.
  const named = (words: ReturnType<typeof useTranslations>, key: string, code: string) => (words.has(key as never) ? words(key as never) : code);

  return {
    sentence(notice: Notice): string {
      const check = texted(notice, "check");
      const name = texted(notice, "name");
      return t(NOTICE_LOOK[notice.kind].line(notice), {
        board: board(notice),
        owner: notice.subject?.ownerName ?? "",
        count: counted(notice, "count"),
        hours: counted(notice, "hours"),
        perPerson: counted(notice, "perPerson"),
        minKib: counted(notice, "minKib"),
        minutes: counted(notice, "minutes"),
        pct: counted(notice, "freePct"),
        reason: named(devices, `reset_${texted(notice, "reason")}`, texted(notice, "reason")),
        release: named(releases, `kind_${texted(notice, "release")}`, texted(notice, "release")),
        version: texted(notice, "version"),
        name: check === "SERVICE_DOWN" ? named(system, `service_${name}`, name) : notice.subject?.name && !notice.subject.hidden ? notice.subject.name : name,
      });
    },

    /** The line under the sentence: the numbers and the next step, in words. */
    about(notice: Notice): string | null {
      switch (notice.kind) {
        case "BOARD_OFFLINE":
          return texted(notice, "since") ? t("aboutOffline", { since: time(texted(notice, "since")) }) : null;
        case "BOARD_CARD": {
          const problem = texted(notice, "problem");
          if (problem === "CARD_FULL") {
            return t("aboutCardFull", { free: gib(counted(notice, "freeMib")), total: gib(counted(notice, "totalMib")) });
          }
          return problem === "WRITE_FAILED" ? t("aboutCardFailures", { count: counted(notice, "writeFailures") }) : t("aboutCardNone");
        }
        case "BOARD_GPS":
          return texted(notice, "problem") === "ANTENNA_OPEN" ? t("aboutGpsAntenna") : t("aboutGpsNoFix", { since: time(texted(notice, "since") || notice.createdAt) });
        case "BOARD_RAM_LOW":
          return t("aboutRam", { floor: counted(notice, "floorKib") });
        case "BOARD_RESET":
          return texted(notice, "bootAt") ? t("aboutReset", { time: time(texted(notice, "bootAt")) }) : null;
        case "BOARD_UPDATE":
          return texted(notice, "stage") === "OFFERED" ? t("aboutUpdateOffered") : texted(notice, "stage") === "FAILED" ? t("aboutUpdateFailed") : null;
        case "UPDATE_FAILED": {
          const result = texted(notice, "result");
          const reason = rollouts.has(`ota_${result}` as never) ? rollouts(`ota_${result}` as never) : null;
          if (texted(notice, "state") === "STUCK") {
            return reason ? t("aboutStuckTry", { reason }) : t("aboutStuckNoTry");
          }
          const state = stateName(texted(notice, "state"));
          return reason ? `${state} · ${reason}` : state;
        }
        case "CAPTURE_STUCK":
          return t("aboutStuck");
        case "SAMPLE_REQUEST":
          return t("aboutRequest");
        case "SAMPLE_AGAIN":
          return t("aboutAgain");
        case "SYSTEM_ALERT":
          return texted(notice, "check") === "WORKER_LOST" && texted(notice, "since") ? t("aboutWorkerLost", { since: time(texted(notice, "since")) }) : null;
        case "ACCOUNT_LOCKED":
          return notice.subject?.login ? t("aboutLocked", { login: notice.subject.login }) : null;
        default:
          return null;
      }
    },

    /** Where the work stands for this reader, as a pill; null for news. */
    state(notice: Notice): { label: string; tone: Tone } | null {
      if (notice.leftAt !== null) {
        return { label: t("stateMoved"), tone: "idle" };
      }
      const item = notice.item;
      if (!item) {
        return null;
      }
      if (item.state === "OPEN") {
        const days = Math.max(0, Math.floor((now.getTime() - new Date(item.openedAt).getTime()) / kDayMs));
        return { label: t("stateOpen", { count: days }), tone: notice.level === "WARNING" || notice.level === "CRITICAL" ? "bad" : "waiting" };
      }
      const at = item.closedAt ? time(item.closedAt) : "";
      if (item.state === "DONE") {
        const outcome = item.outcome ?? "other";
        if (item.actor && item.actor.id === userId) {
          return { label: t("doneSelf", { outcome, time: at }), tone: "good" };
        }
        return { label: item.actor ? t("doneBy", { outcome, who: item.actor.name, time: at }) : t("doneQuiet", { outcome, time: at }), tone: "good" };
      }
      return { label: t(item.state === "CLEARED" ? "stateCleared" : "stateExpired", { time: at }), tone: item.state === "CLEARED" ? "good" : "idle" };
    },

    when(notice: Notice): string {
      return format.relativeTime(new Date(notice.raisedAt), now);
    },
  };
}

/** The fields of a filter that narrow; an empty one is no filter, and the api refuses it as a value. */
function narrowing(filter: NoticeFilter = {}): NoticeFilter {
  return Object.fromEntries(Object.entries(filter).filter(([, value]) => value !== undefined && value !== "")) as NoticeFilter;
}

/** Read, unread, put away or bring back by ids, or every row of a filter; one toast either way. */
export function useNoticeMarks() {
  const t = useTranslations("notices");
  const cache = useQueryClient();
  const notify = useNotify();
  return useMutation({
    mutationFn: ({ action, ids, filter }: { action: MarkAction; ids?: string[]; filter?: NoticeFilter; quiet?: boolean }) =>
      api<{ changed: number } & NoticeCounts>(`/notifications/${action}`, { method: "POST", json: ids ? { ids } : { all: true, ...narrowing(filter) } }),
    onSuccess: (marked, { action, quiet }) => {
      if (!quiet) {
        notify.done(t(`marked_${action}`, { count: marked.changed }));
      }
      void cache.invalidateQueries({ queryKey: NOTICE_KEYS.all });
    },
    onError: notify.failed,
  });
}

/** Xong on the work of these rows: closed for every holder, who all read that this reader did it (KEHOACH 10.11). */
export function useNoticeResolve() {
  const t = useTranslations("notices");
  const cache = useQueryClient();
  const notify = useNotify();
  return useMutation({
    mutationFn: (ids: string[]) => api<{ done: number; skipped: { id: string; reason: string }[] }>("/notifications/resolve", { method: "POST", json: { ids } }),
    onSuccess: (done) => {
      notify.done(t("resolved", { count: done.done }));
      void cache.invalidateQueries({ queryKey: NOTICE_KEYS.all });
    },
    onError: notify.failed,
  });
}

/** The row menu: Xong where the reader may close the work, read or unread, put away or bring back. */
export function useNoticeActions(): (notice: Notice) => RowAction[] {
  const t = useTranslations("notices");
  const marks = useNoticeMarks();
  const resolve = useNoticeResolve();
  const mark = (action: MarkAction, notice: Notice) => () => marks.mutate({ action, ids: [notice.id] });
  return (notice) => [
    ...(notice.item?.resolvable ? [{ key: "resolve", label: t("resolve"), icon: CheckCircleIcon, onSelect: () => resolve.mutate([notice.id]) }] : []),
    notice.readAt === null
      ? { key: "read", label: t("markRead"), icon: EnvelopeOpenIcon, onSelect: mark("read", notice) }
      : { key: "unread", label: t("markUnread"), icon: EnvelopeSimpleIcon, onSelect: mark("unread", notice) },
    notice.archivedAt
      ? { key: "unarchive", label: t("unarchive"), icon: ArrowCounterClockwiseIcon, onSelect: mark("unarchive", notice) }
      : { key: "archive", label: t("archive"), icon: ArchiveIcon, onSelect: mark("archive", notice) },
  ];
}

/** One notice as the bell and the page both draw it, the unread dot ahead of the icon in both. "phone" is the page's row:
 *  two lines like every other row, the state only where no state column stands beside it (KEHOACH 10.11). */
export function NoticeLine({ notice, state = "always" }: { notice: Notice; state?: "always" | "phone" }) {
  const t = useTranslations("notices");
  const say = useNoticeWords();
  const Icon = NOTICE_LOOK[notice.kind].icon;
  const about = say.about(notice);
  const where = say.state(notice);
  const unread = notice.readAt === null && notice.leftAt === null;
  const row = state === "phone";
  const pill = where ? (
    <StatePill tone={where.tone} className={cn("min-w-0 max-w-full shrink", row && "md:hidden")}>
      <span title={where.label} className="min-w-0 truncate">
        {where.label}
      </span>
    </StatePill>
  ) : null;
  return (
    <span className={cn("flex min-w-0 flex-1 gap-2.5 font-normal", row ? "items-center" : "items-start")}>
      <span className={cn("flex w-2 shrink-0 justify-center", !row && "mt-1.5")}>
        {unread ? <span className="size-2 rounded-full bg-kumo-brand" role="img" aria-label={t("unreadDot")} /> : null}
      </span>
      <Icon className={cn("size-4 shrink-0 text-kumo-subtle", !row && "mt-0.5")} aria-hidden />
      {row ? (
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className={cn("max-md:line-clamp-3 max-md:whitespace-normal md:truncate", unread && "font-medium")}>{say.sentence(notice)}</span>
          <span className="flex min-w-0 items-center gap-1.5 text-sm text-kumo-subtle max-md:flex-wrap">
            {pill}
            {about ? (
              <>
                <span title={about} className="min-w-0 max-md:order-last max-md:basis-full max-md:line-clamp-3 max-md:whitespace-normal md:truncate">
                  {about}
                </span>
                <span aria-hidden className="max-md:hidden">
                  ·
                </span>
              </>
            ) : null}
            <span className="shrink-0 tabular-nums">{say.when(notice)}</span>
          </span>
        </span>
      ) : (
        <span className="flex min-w-0 flex-1 flex-col gap-1 whitespace-normal">
          <span className={cn("break-words", unread && "font-medium")}>{say.sentence(notice)}</span>
          {about ? (
            <span title={about} className="line-clamp-2 text-sm text-kumo-subtle">
              {about}
            </span>
          ) : null}
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-kumo-subtle">
            {pill}
            <span className="tabular-nums">{say.when(notice)}</span>
          </span>
        </span>
      )}
    </span>
  );
}
