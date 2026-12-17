"use client";

import { Badge, Button, LinkButton, Popover, Tabs } from "@cloudflare/kumo";
import { BellIcon } from "@phosphor-icons/react";
import { useTranslations } from "next-intl";
import { useEffect, useState, type ReactNode } from "react";

import { Link } from "@/i18n/navigation";
import { NoticeList, useBellNotices, useNoticeCounts } from "./notice-list";
import { useNoticeActions, useNoticeMarks, type NoticeCounts, type NoticeStatus } from "./notice-row";

const kMaxShown = 9;
const TABS: NoticeStatus[] = ["action", "unread", "all"];

const TAB_KEY: Record<NoticeStatus, "tabAction" | "tabUnread" | "tabAll" | "tabArchived"> = {
  action: "tabAction",
  unread: "tabUnread",
  all: "tabAll",
  archived: "tabArchived",
};

/** The unread count, red while critical work stays open for an ADMIN (KEHOACH 10.11). */
function Counted({ counts, children }: { counts: NoticeCounts | undefined; children: ReactNode }) {
  const t = useTranslations("notices");
  const unread = counts?.unread ?? 0;
  const critical = (counts?.critical ?? 0) > 0;
  return (
    <span className="relative inline-flex">
      {children}
      {unread > 0 ? (
        <Badge variant={critical ? "error" : "warning"} className="pointer-events-none absolute -top-1 -right-1 px-1.5 tabular-nums">
          {unread > kMaxShown ? `${kMaxShown}+` : unread}
          {critical ? <span className="sr-only">{t("criticalOpen")}</span> : null}
        </Badge>
      ) : critical ? (
        <span
          role="img"
          aria-label={t("criticalOpen")}
          className="pointer-events-none absolute top-1 right-1 size-2.5 rounded-full bg-kumo-danger ring-2 ring-kumo-base"
        />
      ) : null}
    </span>
  );
}

/** The bell of the top bar, as face attendance's: the newest notices in three tabs on a desk, the page itself on a phone
 *  (KEHOACH 10.11, 10.12). */
export function NoticeBell() {
  const t = useTranslations("notices");
  const counts = useNoticeCounts();
  const marks = useNoticeMarks();
  const actionsOf = useNoticeActions();
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<NoticeStatus | null>(null);
  const first: NoticeStatus = (counts.data?.action ?? 0) > 0 ? "action" : (counts.data?.unread ?? 0) > 0 ? "unread" : "all";
  const tab = picked ?? first;
  const listed = useBellNotices(tab, open);
  const unreadHere = tab === "action" ? (listed.data ?? []).some((one) => one.readAt === null && one.leftAt === null) : (counts.data?.unread ?? 0) > 0;

  // The first tab with something in it once the counts are in; it then stays while they move under the reader.
  useEffect(() => {
    if (open && picked === null && counts.data) {
      setPicked(first);
    }
  }, [open, picked, counts.data, first]);

  const counted = (status: NoticeStatus) => (status === "action" ? counts.data?.action : status === "unread" ? counts.data?.unread : undefined);

  return (
    <>
      <span className="md:hidden">
        <Counted counts={counts.data}>
          <LinkButton href="/notifications" variant="ghost" shape="square" icon={BellIcon} aria-label={t("title")} />
        </Counted>
      </span>
      <span className="hidden md:inline-flex">
        <Popover
          open={open}
          onOpenChange={(next) => {
            if (next) {
              setPicked(null);
            }
            setOpen(next);
          }}
        >
          <Counted counts={counts.data}>
            <Popover.Trigger render={<Button variant="ghost" shape="square" icon={BellIcon} aria-label={t("title")} />} />
          </Counted>
          <Popover.Content className="w-[25rem] p-0">
            <div className="flex flex-col gap-2.5 border-b border-kumo-hairline px-4 py-3">
              <Popover.Title>{t("title")}</Popover.Title>
              <Tabs
                variant="segmented"
                size="sm"
                value={tab}
                onValueChange={(next) => setPicked(next as NoticeStatus)}
                tabs={TABS.map((status) => ({
                  value: status,
                  label: (
                    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                      {t(TAB_KEY[status])}
                      {counted(status) ? <span className="text-kumo-subtle tabular-nums">{counted(status)}</span> : null}
                    </span>
                  ),
                }))}
              />
            </div>
            <NoticeList status={tab} onGo={() => setOpen(false)} actionsOf={actionsOf} />
            <div className="flex items-center justify-between gap-2 border-t border-kumo-hairline px-2 py-2">
              {unreadHere ? (
                <Button variant="ghost" size="sm" loading={marks.isPending} onClick={() => marks.mutate({ action: "read", filter: { status: tab } })}>
                  {t("markAll")}
                </Button>
              ) : (
                <span />
              )}
              <Link href={`/notifications?tab=${tab}`} className="px-2 text-kumo-link hover:underline" onClick={() => setOpen(false)}>
                {t("seeAll")}
              </Link>
            </div>
          </Popover.Content>
        </Popover>
      </span>
    </>
  );
}
