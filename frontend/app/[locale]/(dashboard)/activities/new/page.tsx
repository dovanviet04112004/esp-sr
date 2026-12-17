"use client";

import { Button } from "@cloudflare/kumo";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";

import { ActivityForm, blankDraft, bodyOf, complete, Script, type Draft } from "@/components/activities/activity-form";
import { ACTIVITY_KEYS, type Activity } from "@/components/activities/shared";
import { useCommandSets } from "@/components/commands/send-set";
import { useCrumb } from "@/components/nav/breadcrumb";
import { BottomBar } from "@/components/ui/bottom-bar";
import { shownInline, useNotify } from "@/components/ui/notify";
import { PageHeader, PageLayout } from "@/components/ui/page";
import { useRouter } from "@/i18n/navigation";
import { api } from "@/lib/api";

/** A new kind of work, from the shape most have: one picture, one note (KEHOACH 10.17). */
export default function NewActivityPage() {
  const t = useTranslations("activities");
  const common = useTranslations("common");
  const router = useRouter();
  const cache = useQueryClient();
  const notify = useNotify();
  const sets = useCommandSets();
  const [draft, setDraft] = useState<Draft>(() => blankDraft([]));
  const works = sets.data?.rows.filter((one) => one.kind === "ACTIVITIES");
  const only = works?.length === 1 ? works[0]?.id : undefined;
  useCrumb(t("add"));

  // With one set of work there is nothing to choose, so the new one goes into it.
  useEffect(() => {
    if (only) {
      setDraft((held) => (held.setIds.length === 0 ? { ...held, setIds: [only] } : held));
    }
  }, [only]);

  const save = useMutation({
    mutationFn: () => api<Activity>("/activities", { method: "POST", json: bodyOf(draft) }),
    onSuccess: (made) => {
      void cache.invalidateQueries({ queryKey: ACTIVITY_KEYS.all });
      void cache.invalidateQueries({ queryKey: ["command-sets"] });
      notify.done(t("created", { name: made.name }), made.sets.length > 0 ? t("savedHint") : t("savedNoSet"));
      router.push(`/activities/${made.id}`);
    },
    onError: shownInline,
  });

  return (
    <>
      <PageHeader title={t("add")} description={t("addLead")} />
      <PageLayout aside={<Script draft={draft} />}>
        <ActivityForm draft={draft} onChange={setDraft} error={save.error} disabled={save.isPending} />
        <BottomBar pinned className="justify-end">
          <Button variant="secondary" disabled={save.isPending} onClick={() => router.push("/activities")}>
            {common("cancel")}
          </Button>
          <Button variant="primary" loading={save.isPending} disabled={!complete(draft)} onClick={() => save.mutate()}>
            {t("create")}
          </Button>
        </BottomBar>
      </PageLayout>
    </>
  );
}
