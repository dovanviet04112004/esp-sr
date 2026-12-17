"use client";

import { Banner, Button, Checkbox, Input, LayerCard, LayerDialog } from "@cloudflare/kumo";
import { PaperPlaneTiltIcon, PencilSimpleIcon, TrashIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useState } from "react";

import { useActionWords, useActivities } from "@/components/activities/shared";
import {
  CommandEditor,
  complete,
  faultsIn,
  faultsOf,
  linesOf,
  sendable,
  type CommandSetDetail,
  type EditedLine,
} from "@/components/commands/command-editor";
import { SendToBoards } from "@/components/commands/send-set";
import { DeviceCell, OnlinePill } from "@/components/devices/shared";
import { useCrumb } from "@/components/nav/breadcrumb";
import { Failed, isGone } from "@/components/ui/failed";
import { AsideCard, Facts, PageHeader, PageLayout } from "@/components/ui/page";
import { StatePill } from "@/components/ui/pill";
import { SkeletonLine } from "@/components/ui/skeleton";
import { Link, useRouter } from "@/i18n/navigation";
import { shownInline, useNotify } from "@/components/ui/notify";
import { api, ApiError } from "@/lib/api";
import { useFault } from "@/lib/fault";

/** One command set: its lines edited in place, the boards that use it and their state (KEHOACH 10.12). */
export default function CommandSetPage() {
  const t = useTranslations("commands");
  const common = useTranslations("common");
  const format = useFormatter();
  const router = useRouter();
  const cache = useQueryClient();
  const notify = useNotify();
  const faultOf = useFault();
  const { id } = useParams<{ id: string }>();
  const set = useQuery({ queryKey: ["command-sets", "one", id], queryFn: () => api<CommandSetDetail>(`/command-sets/${id}`) });
  const held = set.data;
  useCrumb(held?.name ?? (isGone(set.error) ? common("goneTitle") : undefined));
  const [lines, setLines] = useState<EditedLine[] | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [sending, setSending] = useState(false);
  const [removing, setRemoving] = useState(false);

  useEffect(() => {
    if (held) {
      setLines(linesOf(held));
    }
  }, [held]);

  const refresh = () => {
    void cache.invalidateQueries({ queryKey: ["command-sets"] });
    void cache.invalidateQueries({ queryKey: ["devices"] });
  };
  const save = useMutation({
    mutationFn: () => api<CommandSetDetail>(`/command-sets/${id}`, { method: "PATCH", json: { commands: sendable(lines ?? []) } }),
    onSuccess: (saved) => {
      refresh();
      notify.done(t("saved"), saved.behindCount > 0 ? t("savedBehind", { count: saved.behindCount }) : undefined);
    },
    onError: shownInline,
  });
  const resend = useMutation({
    mutationFn: () => api<{ sent: string[] }>(`/command-sets/${id}/send-behind`, { method: "POST" }),
    onSuccess: (done) => {
      refresh();
      notify.done(t("sent", { count: done.sent.length }), t("sentHint"));
    },
    onError: shownInline,
  });
  const remove = useMutation({
    mutationFn: () => api<void>(`/command-sets/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: ["command-sets"] });
      notify.done(t("deleted", { name: held?.name ?? "" }));
      router.replace("/command-sets");
    },
    onError: shownInline,
  });

  if (set.isError) {
    return (
      <>
        <PageHeader title={t("title")} />
        <Failed onRetry={() => void set.refetch()} error={set.error} />
      </>
    );
  }

  const works = held?.kind === "ACTIVITIES";
  const dirty = !works && held !== undefined && lines !== null && JSON.stringify(sendable(lines)) !== JSON.stringify(sendable(linesOf(held)));
  const refusal = save.error instanceof ApiError ? save.error : null;
  const typed = lines ? faultsIn(lines, (key, values) => t(key, values)) : {};
  const wrong = Object.keys(typed).length > 0;
  const unfinished = lines !== null && !complete(lines);
  // The api's own refusal shows only for what the check while typing could not see.
  const faults = wrong || !refusal ? typed : faultsOf(refusal.code, refusal.fields, (key) => t(key));

  return (
    <>
      <PageHeader
        title={held?.name ?? t("title")}
        description={held?.note ?? undefined}
        meta={
          held ? (
            <>
              <StatePill tone="idle">{t(`kind_${held.kind}`)}</StatePill>
              {held.behindCount > 0 ? <StatePill tone="waiting">{t("behindCount", { count: held.behindCount })}</StatePill> : null}
            </>
          ) : undefined
        }
        actions={
          held ? (
            <Button variant="primary" icon={PaperPlaneTiltIcon} disabled={dirty} onClick={() => setSending(true)}>
              {t("sendTo")}
            </Button>
          ) : undefined
        }
      />
      <PageLayout
        aside={
          <>
            <AsideCard title={t("factsTitle")}>
              {held ? (
                <Facts
                  rows={[
                    works ? [t("activityCount"), held.activityCount] : [t("commandCount"), held.commandCount],
                    [t("deviceCount"), held.deviceCount],
                    [t("updatedAt"), format.dateTime(new Date(held.updatedAt), "medium")],
                  ]}
                />
              ) : (
                <SkeletonLine minWidth={30} maxWidth={60} />
              )}
            </AsideCard>
            {held && held.deviceCount > 0 ? (
              <AsideCard title={t("usedBy", { count: held.deviceCount })}>
                <div className="flex flex-col gap-3">
                  <ul className="-mx-2 -my-1 flex flex-col">
                    {held.devices.map((one) => (
                      <li key={one.deviceId}>
                        <Link
                          href={`/devices/${one.deviceId}`}
                          className="flex min-h-11 items-center justify-between gap-3 rounded-md px-2 py-1.5 hover:bg-kumo-tint"
                        >
                          <DeviceCell row={one} />
                          <span className="flex shrink-0 flex-wrap justify-end gap-1.5">
                            {one.commandsRefusal ? <StatePill tone="bad">{t("refused")}</StatePill> : null}
                            {one.behind ? <StatePill tone="waiting">{t("behind")}</StatePill> : null}
                            <OnlinePill online={one.online} />
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                  {held.behindCount > 0 ? (
                    <Button variant="primary" size="sm" icon={PaperPlaneTiltIcon} className="self-start" loading={resend.isPending} onClick={() => resend.mutate()}>
                      {t("sendBehind", { count: held.behindCount })}
                    </Button>
                  ) : null}
                  {resend.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(resend.error)} /> : null}
                  {held.deviceCount > held.devices.length ? (
                    <Link href={`/devices?commandSetId=${id}`} className="text-sm text-kumo-link hover:underline">
                      {t("seeBoards", { count: held.deviceCount })}
                    </Link>
                  ) : null}
                </div>
              </AsideCard>
            ) : null}
          </>
        }
        extra={
          held ? (
            <AsideCard title={t("careTitle")}>
              <div className="flex flex-col gap-2">
                <Button variant="secondary" icon={PencilSimpleIcon} className="w-full justify-start" onClick={() => setRenaming(true)}>
                  {t("rename")}
                </Button>
                <Button
                  variant="secondary-destructive"
                  icon={TrashIcon}
                  className="w-full justify-start"
                  disabled={held.deviceCount > 0}
                  onClick={() => setRemoving(true)}
                >
                  {t("delete")}
                </Button>
                {held.deviceCount > 0 ? <p className="m-0 text-sm text-pretty text-kumo-subtle">{t("deleteInUse")}</p> : null}
              </div>
            </AsideCard>
          ) : undefined
        }
      >
        {works ? (
          <SetWorks set={held} onSaved={refresh} />
        ) : (
          <LayerCard>
            <LayerCard.Secondary className="justify-between">
              <span>{t("linesTitle")}</span>
              <span className="text-sm font-normal text-kumo-subtle">{t("linesRule")}</span>
            </LayerCard.Secondary>
            <LayerCard.Primary className="flex flex-col gap-4">
              {lines ? (
                <CommandEditor
                  lines={lines}
                  onChange={(next) => {
                    setLines(next);
                    save.reset();
                  }}
                  faults={faults}
                  disabled={save.isPending}
                />
              ) : (
                <SkeletonLine minWidth={40} maxWidth={90} />
              )}
              {save.isError && Object.keys(faults).length === 0 ? (
                <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(save.error)} />
              ) : null}
              {dirty ? (
                <div className="flex flex-wrap items-center justify-end gap-2 border-t border-kumo-hairline pt-4">
                  <span className={wrong || unfinished ? "me-auto text-sm text-kumo-danger" : "me-auto text-sm text-kumo-subtle"}>
                    {wrong ? t("fixFirst") : unfinished ? t("fillFirst") : held && held.deviceCount > 0 ? t("saveThenSend") : t("unsaved")}
                  </span>
                  <Button variant="secondary" disabled={save.isPending} onClick={() => held && setLines(linesOf(held))}>
                    {t("discard")}
                  </Button>
                  <Button variant="primary" loading={save.isPending} disabled={wrong || unfinished} onClick={() => save.mutate()}>
                    {t("save")}
                  </Button>
                </div>
              ) : null}
            </LayerCard.Primary>
          </LayerCard>
        )}
      </PageLayout>

      {held && sending ? <SendToBoards set={held} onClose={() => setSending(false)} /> : null}

      {held && renaming ? <RenameSet set={held} open onOpenChange={setRenaming} /> : null}
      <LayerDialog.Alert open={removing} onOpenChange={setRemoving} dismissDisabled={remove.isPending}>
        <LayerDialog.Content closeLabel={common("close")}>
          <LayerDialog.Title>{t("deleteTitle", { name: held?.name ?? "" })}</LayerDialog.Title>
          <LayerDialog.Description>{t("deleteWarn")}</LayerDialog.Description>
          <LayerDialog.Body>
            <div className="flex flex-col gap-3">
              <p className="m-0 text-sm text-kumo-subtle">{works ? t("deleteBodyWork") : t("deleteBody", { count: held?.commandCount ?? 0 })}</p>
              {remove.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(remove.error)} /> : null}
            </div>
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

/** The kinds of work of a set, ticked from all there are; each opens to its own page (KEHOACH 10.17). */
function SetWorks({ set, onSaved }: { set: CommandSetDetail; onSaved: () => void }) {
  const t = useTranslations("commands");
  const activities = useTranslations("activities");
  const notify = useNotify();
  const faultOf = useFault();
  const all = useActivities();
  const words = useActionWords();
  const held = set.activities.map((one) => one.id);
  const [picked, setPicked] = useState<string[]>(held);
  const version = set.updatedAt;
  useEffect(() => setPicked(set.activities.map((one) => one.id)), [version]);
  const dirty = [...picked].sort().join() !== [...held].sort().join();
  const save = useMutation({
    mutationFn: () => api<CommandSetDetail>(`/command-sets/${set.id}`, { method: "PATCH", json: { activityIds: picked } }),
    onSuccess: (saved) => {
      onSaved();
      notify.done(t("saved"), saved.behindCount > 0 ? t("savedBehind", { count: saved.behindCount }) : undefined);
    },
    onError: shownInline,
  });
  return (
    <LayerCard>
      <LayerCard.Secondary className="justify-between">
        <span>{t("worksTitle")}</span>
        <Link href="/activities/new" className="text-sm font-normal text-kumo-link hover:underline">
          {activities("add")}
        </Link>
      </LayerCard.Secondary>
      <LayerCard.Primary className="flex flex-col gap-4">
        {all.data ? (
          <Checkbox.Group legend={t("worksLegend")} value={picked} disabled={save.isPending} onValueChange={setPicked} className="gap-4">
            {all.data.rows.map((one) => (
              <div key={one.id} className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                <div className="flex min-w-0 flex-col gap-1">
                  <Checkbox.Item value={one.id} label={one.name} />
                  <span className="ps-6 text-sm text-pretty text-kumo-subtle">
                    {[activities("saying", { phrase: one.phrase }), one.actions.map(words).join(" → ")].join(" · ")}
                  </span>
                </div>
                <Link href={`/activities/${one.id}`} className="text-sm text-kumo-link hover:underline">
                  {t("openWork")}
                </Link>
              </div>
            ))}
          </Checkbox.Group>
        ) : (
          <SkeletonLine minWidth={40} maxWidth={90} />
        )}
        <p className="m-0 text-sm text-pretty text-kumo-subtle">{t("worksHeard")}</p>
        {save.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(save.error)} /> : null}
        {dirty ? (
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-kumo-hairline pt-4">
            <span className="me-auto text-sm text-kumo-subtle">{picked.length === 0 ? t("worksNone") : set.deviceCount > 0 ? t("saveThenSend") : t("unsaved")}</span>
            <Button variant="secondary" disabled={save.isPending} onClick={() => setPicked(held)}>
              {t("discard")}
            </Button>
            <Button variant="primary" loading={save.isPending} disabled={picked.length === 0} onClick={() => save.mutate()}>
              {t("save")}
            </Button>
          </div>
        ) : null}
      </LayerCard.Primary>
    </LayerCard>
  );
}

function RenameSet({ set, open, onOpenChange }: { set: CommandSetDetail; open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useTranslations("commands");
  const common = useTranslations("common");
  const cache = useQueryClient();
  const notify = useNotify();
  const faultOf = useFault();
  const [name, setName] = useState(set.name);
  const [note, setNote] = useState(set.note ?? "");
  const save = useMutation({
    mutationFn: () => api<CommandSetDetail>(`/command-sets/${set.id}`, { method: "PATCH", json: { name: name.trim(), note: note.trim() || null } }),
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: ["command-sets"] });
      notify.done(t("renamed"));
      onOpenChange(false);
    },
    onError: shownInline,
  });
  return (
    <LayerDialog.Root open={open} onOpenChange={onOpenChange} dismissDisabled={save.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("rename")}</LayerDialog.Title>
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            <Input label={t("name")} value={name} onChange={(e) => setName(e.target.value)} />
            <Input label={t("note")} value={note} onChange={(e) => setNote(e.target.value)} />
            {save.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(save.error)} /> : null}
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary loading={save.isPending} disabled={!name.trim()} onClick={() => save.mutate()}>
            {t("save")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}
