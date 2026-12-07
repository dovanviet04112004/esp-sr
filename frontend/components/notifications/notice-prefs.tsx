"use client";

import { Checkbox } from "@cloudflare/kumo";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { Fragment } from "react";

import { Failed } from "@/components/ui/failed";
import { useNotify } from "@/components/ui/notify";
import { SkeletonLine } from "@/components/ui/skeleton";
import { api } from "@/lib/api";
import { NOTICE_KEYS } from "@/lib/socket";
import { NOTICE_CATEGORIES, NOTICE_LOOK, type NoticeKind } from "./kinds";

// Push comes with web push (KEHOACH 10.11); until then the web is the one channel.
type Channel = "IN_APP";

interface Preference {
  kind: NoticeKind;
  channel: Channel;
  on: boolean;
}

interface Offered extends Preference {
  /** False for a work item's in-app switch, which stays on. */
  mutable: boolean;
}

const CHANNELS: Channel[] = ["IN_APP"];

/** One switch per kind this account's role receives, grouped as the inbox groups them, every kind on until turned off. */
export function NoticePreferences() {
  const t = useTranslations("notices");
  const cache = useQueryClient();
  const notify = useNotify();

  const prefs = useQuery({ queryKey: NOTICE_KEYS.prefs, queryFn: () => api<Offered[]>("/notifications/preferences") });

  // The box flips at once and flips back if the api refuses, so a tap never looks ignored.
  const set = useMutation({
    mutationFn: (body: Preference) => api<Offered[]>("/notifications/preferences", { method: "POST", json: body }),
    onMutate: async (body) => {
      await cache.cancelQueries({ queryKey: NOTICE_KEYS.prefs });
      const was = cache.getQueryData<Offered[]>(NOTICE_KEYS.prefs);
      cache.setQueryData<Offered[]>(NOTICE_KEYS.prefs, (held) =>
        (held ?? []).map((row) => (row.kind === body.kind && row.channel === body.channel ? { ...row, on: body.on } : row)),
      );
      return { was };
    },
    onSuccess: () => notify.done(t("prefsSaved")),
    onError: (fell: unknown, _body, held) => {
      cache.setQueryData(NOTICE_KEYS.prefs, held?.was);
      notify.failed(fell);
    },
    onSettled: () => void cache.invalidateQueries({ queryKey: NOTICE_KEYS.prefs }),
  });

  const cell = (kind: NoticeKind, channel: Channel) => prefs.data?.find((row) => row.kind === kind && row.channel === channel);
  const shown = (Object.keys(NOTICE_LOOK) as NoticeKind[]).filter((kind) => prefs.isPending || prefs.data?.some((row) => row.kind === kind));
  const groups = NOTICE_CATEGORIES.map((category) => ({ category, kinds: shown.filter((kind) => NOTICE_LOOK[kind].category === category) }));

  if (prefs.isError) {
    return <Failed onRetry={() => void prefs.refetch()} />;
  }

  return (
    <div role="table" aria-label={t("prefsTitle")} className="flex w-full flex-col">
      <div role="row" className="grid grid-cols-[1fr_6rem] items-end gap-2 pb-2 text-sm text-kumo-subtle">
        <span role="columnheader" />
        {CHANNELS.map((channel) => (
          <span key={channel} role="columnheader" className="text-center">
            {t(`channel${channel}`)}
          </span>
        ))}
      </div>
      {groups
        .filter((group) => group.kinds.length > 0)
        .map(({ category, kinds }) => (
          <Fragment key={category}>
            <div role="row" className="border-t border-kumo-hairline pt-4 pb-1 text-sm font-medium text-kumo-subtle">
              <span role="rowheader">{t(`category${category}`)}</span>
            </div>
            {kinds.map((kind) => (
              <div key={kind} role="row" className="grid min-h-11 grid-cols-[1fr_6rem] items-center gap-2 border-t border-kumo-hairline py-1">
                <span role="rowheader" className="flex min-w-0 flex-col">
                  <span>{t(NOTICE_LOOK[kind].label)}</span>
                  {cell(kind, "IN_APP")?.mutable === false ? <span className="text-sm text-kumo-subtle">{t("prefsLocked")}</span> : null}
                </span>
                {CHANNELS.map((channel) => (
                  <span key={channel} role="cell" className="flex justify-center">
                    {prefs.isPending ? (
                      <SkeletonLine minWidth={22} maxWidth={22} />
                    ) : (
                      <Checkbox
                        aria-label={`${t(NOTICE_LOOK[kind].label)} · ${t(`channel${channel}`)}`}
                        checked={cell(kind, channel)?.on ?? false}
                        disabled={cell(kind, channel)?.mutable === false}
                        onCheckedChange={(checked: boolean) => set.mutate({ kind, channel, on: checked })}
                      />
                    )}
                  </span>
                ))}
              </div>
            ))}
          </Fragment>
        ))}
    </div>
  );
}
