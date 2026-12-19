"use client";

import { Banner, Button, LayerDialog } from "@cloudflare/kumo";
import { PaperPlaneTiltIcon, TrashIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useParams } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useState } from "react";

import { ActivityForm, bodyOf, complete, draftOf, Script, type Draft } from "@/components/activities/activity-form";
import { ACTIVITY_KEYS, useActivity, type Activity } from "@/components/activities/shared";
import { SendToBoards, useCommandSets } from "@/components/commands/send-set";
import { useCrumb } from "@/components/nav/breadcrumb";
import { BottomBar } from "@/components/ui/bottom-bar";
import { Failed, isGone } from "@/components/ui/failed";
import { shownInline, useNotify } from "@/components/ui/notify";
import { AsideCard, Facts, PageHeader, PageLayout } from "@/components/ui/page";
import { SkeletonLine } from "@/components/ui/skeleton";
import { Link, useRouter } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { useFault } from "@/lib/fault";
import { JOURNAL_OTHER_KEY } from "@/lib/generated/journal";

/** One kind of work: its fields, the conversation they make, and where it goes from here (KEHOACH 10.17). */
export default function ActivityPage() {
  const t = useTranslations("activities");
  const common = useTranslations("common");
  const format = useFormatter();
  const router = useRouter();
  const cache = useQueryClient();
  const notify = useNotify();
  const faultOf = useFault();
  const { id } = useParams<{ id: string }>();
  const activity = useActivity(id);
  const held = activity.data;
  const builtIn = held?.key === JOURNAL_OTHER_KEY;
  const [draft, setDraft] = useState<Draft | null>(null);
  const [removing, setRemoving] = useState(false);
  const [sending, setSending] = useState<{ id: string; name: string } | null>(null);
  const sets = useCommandSets();
  useCrumb(held?.name ?? (isGone(activity.error) ? common("goneTitle") : undefined));

  // The page reads again while lines wait for their voice, which must not wipe what is being typed.
  const version = held?.updatedAt;
  useEffect(() => {
    if (held) {
      setDraft(draftOf(held));
    }
  }, [version]);

  const refresh = () => {
    void cache.invalidateQueries({ queryKey: ACTIVITY_KEYS.all });
    void cache.invalidateQueries({ queryKey: ["command-sets"] });
    void cache.invalidateQueries({ queryKey: ["devices"] });
  };
  const save = useMutation({
    mutationFn: (body: Draft) => api<Activity>(`/activities/${id}`, { method: "PATCH", json: { ...bodyOf(body), setIds: builtIn ? undefined : body.setIds } }),
    onSuccess: refresh,
    onError: shownInline,
  });
  const remove = useMutation({
    mutationFn: () => api<void>(`/activities/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      refresh();
      notify.done(t("deleted", { name: held?.name ?? "" }));
      router.replace("/activities");
    },
    onError: shownInline,
  });

  if (activity.isError) {
    return (
      <>
        <PageHeader title={t("title")} />
        <Failed onRetry={() => void activity.refetch()} error={activity.error} back={{ href: "/activities", label: t("title") }} />
      </>
    );
  }
  const dirty = held !== undefined && draft !== null && JSON.stringify(bodyOf(draft)) !== JSON.stringify(bodyOf(draftOf(held)));
  const inSets = (sets.data?.rows ?? []).filter((one) => held?.sets.some((set) => set.id === one.id));
  const behind = inSets.find((one) => one.behindCount > 0);
  const used = inSets.find((one) => one.deviceCount > 0);

  return (
    <>
      <PageHeader title={held?.name ?? t("title")} description={held ? t("saying", { phrase: held.phrase }) : undefined} />
      <PageLayout
        aside={draft ? <Script draft={draft} held={held} /> : <SkeletonLine minWidth={40} maxWidth={80} />}
        extra={
          held ? (
            <AsideCard title={t("careTitle")}>
              <div className="flex flex-col gap-4">
                <Facts
                  rows={[
                    [
                      t("entriesColumn"),
                      held.entries > 0 ? (
                        <Link key="entries" href={`/captures?activity=${held.key}`} className="text-kumo-link hover:underline">
                          {format.number(held.entries)}
                        </Link>
                      ) : (
                        0
                      ),
                    ],
                    [t("updatedAt"), format.dateTime(new Date(held.updatedAt), "medium")],
                  ]}
                />
                <ul className="m-0 flex list-none flex-col gap-1 p-0">
                  {held.sets.map((one) => (
                    <li key={one.id}>
                      <Link href={`/command-sets/${one.id}`} className="text-kumo-link hover:underline">
                        {t("openSet", { name: one.name })}
                      </Link>
                    </li>
                  ))}
                </ul>
                {builtIn ? null : (
                  <Button variant="secondary-destructive" icon={TrashIcon} className="w-full justify-start" onClick={() => setRemoving(true)}>
                    {t("delete")}
                  </Button>
                )}
              </div>
            </AsideCard>
          ) : undefined
        }
      >
        {behind && !dirty ? (
          <Banner
            className="mb-4"
            variant="alert"
            icon={<PaperPlaneTiltIcon weight="fill" />}
            title={t("behindTitle", { count: behind.behindCount, name: behind.name })}
            description={t("behindHint")}
            action={
              <Button variant="primary" size="sm" onClick={() => setSending(behind)}>
                {t("sendNow")}
              </Button>
            }
          />
        ) : null}
        {draft ? <ActivityForm draft={draft} onChange={setDraft} error={save.error} ownId={id} builtIn={builtIn} disabled={save.isPending} /> : <SkeletonLine minWidth={40} maxWidth={90} />}
        {dirty && held && draft ? (
          <BottomBar pinned className="justify-end">
            <Button
              variant="secondary"
              disabled={save.isPending}
              onClick={() => {
                save.reset();
                setDraft(draftOf(held));
              }}
            >
              {t("discard")}
            </Button>
            <Button
              variant={used ? "secondary" : "primary"}
              loading={save.isPending}
              disabled={!complete(draft)}
              onClick={() => save.mutate(draft, { onSuccess: (saved) => notify.done(t("saved"), saved.sets.length > 0 ? undefined : t("savedNoSet")) })}
            >
              {t("save")}
            </Button>
            {used ? (
              <Button
                variant="primary"
                icon={PaperPlaneTiltIcon}
                disabled={!complete(draft) || save.isPending}
                onClick={() => save.mutate(draft, { onSuccess: () => setSending(used) })}
              >
                {t("saveAndSend")}
              </Button>
            ) : null}
          </BottomBar>
        ) : null}
      </PageLayout>

      {sending ? <SendToBoards set={sending} onClose={() => setSending(null)} /> : null}
      <LayerDialog.Alert open={removing} onOpenChange={setRemoving} dismissDisabled={remove.isPending}>
        <LayerDialog.Content closeLabel={common("close")}>
          <LayerDialog.Title>{t("deleteTitle", { name: held?.name ?? "" })}</LayerDialog.Title>
          <LayerDialog.Description>{t("deleteWarn")}</LayerDialog.Description>
          <LayerDialog.Body>
            {remove.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(remove.error)} /> : <span />}
          </LayerDialog.Body>
          <LayerDialog.Actions dismissLabel={common("cancel")}>
            <LayerDialog.Actions.Primary variant="destructive" loading={remove.isPending} onClick={() => remove.mutate()}>
              {t("delete")}
            </LayerDialog.Actions.Primary>
          </LayerDialog.Actions>
        </LayerDialog.Content>
      </LayerDialog.Alert>
    </>
  );
}
