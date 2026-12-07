"use client";

import { Loader } from "@cloudflare/kumo";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";

import { NOTICE_LOOK, type Notice } from "@/components/notifications/kinds";
import { useReader } from "@/components/notifications/notice-list";
import { Failed } from "@/components/ui/failed";
import { PageHeader, PageLayout } from "@/components/ui/page";
import { useRouter } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { NOTICE_KEYS } from "@/lib/socket";

/** Where a tapped push lands: the notice turns read, then the one table of pages in the web picks where to go (KEHOACH 10.11). */
export default function OpenNoticePage() {
  const t = useTranslations("notices");
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { role } = useReader();
  const cache = useQueryClient();
  const [fault, setFault] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (role === null) {
      return;
    }
    let left = false;
    void (async () => {
      try {
        const notice = await api<Notice>(`/notifications/${encodeURIComponent(id)}`);
        // A read mark that fails must not keep the reader from the page the notice opens.
        await api("/notifications/read", { method: "POST", json: { ids: [notice.id] } }).catch(() => undefined);
        void cache.invalidateQueries({ queryKey: NOTICE_KEYS.all });
        if (!left) {
          router.replace(NOTICE_LOOK[notice.kind].path(notice, { role }) ?? "/notifications");
        }
      } catch (fell) {
        if (!left) {
          setFault(fell);
        }
      }
    })();
    return () => {
      left = true;
    };
  }, [id, attempt, router, cache, role]);

  if (fault !== null) {
    return (
      <>
        <PageHeader title={t("title")} />
        <PageLayout>
          <Failed
            error={fault}
            back={{ href: "/notifications", label: t("seeAll") }}
            onRetry={() => {
              setFault(null);
              setAttempt((count) => count + 1);
            }}
          />
        </PageLayout>
      </>
    );
  }
  return (
    <div className="grid place-items-center py-16">
      <Loader />
    </div>
  );
}
