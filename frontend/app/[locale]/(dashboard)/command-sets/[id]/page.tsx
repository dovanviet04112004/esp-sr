"use client";

import { Banner, Button, Checkbox, Input, LayerCard, LayerDialog, Switch } from "@cloudflare/kumo";
import { PaperPlaneTiltIcon, PencilSimpleIcon, PlusIcon, TrashIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useState } from "react";

import { useActionWords, useActivities } from "@/components/activities/shared";
import { CommandEditor, complete, faultsIn, faultsOf, linesOf, sendable, type CommandSetDetail, type EditedLine } from "@/components/commands/command-editor";
import { SendToBoards, SetStatePill } from "@/components/commands/send-set";
import { DeviceCell } from "@/components/devices/shared";
import { useCrumb } from "@/components/nav/breadcrumb";
import { BottomBar } from "@/components/ui/bottom-bar";
import { Failed, isGone } from "@/components/ui/failed";
import { shownInline, useNotify } from "@/components/ui/notify";
import { AsideCard, PageHeader, PageLayout } from "@/components/ui/page";
import { StatePill } from "@/components/ui/pill";
import { SkeletonLine } from "@/components/ui/skeleton";
import { Link, useRouter } from "@/i18n/navigation";
import { api, ApiError } from "@/lib/api";
import { useFault } from "@/lib/fault";
import { JOURNAL_OTHER_KEY } from "@/lib/generated/journal";

// A board on its way to a set fetches clips for up to a few minutes; its step is read again this often until it is there.
const kFollowMs = 5_000;

/** One set: its commands or its kinds of work edited in place, and the boards that use it with the step each is at
 *  (KEHOACH 10.12, 10.17). */
export default function CommandSetPage() {
  const t = useTranslations("commands");
  const common = useTranslations("common");
  const format = useFormatter();
  const cache = useQueryClient();
  const notify = useNotify();
  const { id } = useParams<{ id: string }>();
  const set = useQuery({
    queryKey: ["command-sets", "one", id],
    queryFn: () => api<CommandSetDetail>(`/command-sets/${id}`),
    refetchInterval: (query) => (query.state.data?.devices.some((one) => one.state === "VOICING" || (one.state === "SENT" && one.online)) ? kFollowMs : false),
  });
  const held = set.data;
  useCrumb(held?.name ?? (isGone(set.error) ? common("goneTitle") : undefined));
  const [lines, setLines] = useState<EditedLine[] | null>(null);
  const [works, setWorks] = useState<string[] | null>(null);
  const [ids, setIds] = useState(false);
  const [sending, setSending] = useState(false);

  // The page reads again while boards are on their way, which must not wipe what is being typed.
  const version = held?.updatedAt;
  useEffect(() => {
    if (held) {
      setLines(linesOf(held));
      setWorks(held.activities.map((one) => one.id));
    }
  }, [version]);

  const guided = held?.kind === "ACTIVITIES";
  const asHeld = held ? JSON.stringify(guided ? held.activities.map((one) => one.id).sort() : sendable(linesOf(held))) : "";
  const asTyped = JSON.stringify(guided ? [...(works ?? [])].sort() : sendable(lines ?? []));
  const dirty = held !== undefined && lines !== null && works !== null && asHeld !== asTyped;
  const save = useMutation({
    mutationFn: () => api<CommandSetDetail>(`/command-sets/${id}`, { method: "PATCH", json: guided ? { activityIds: works } : { commands: sendable(lines ?? []) } }),
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: ["command-sets"] });
      void cache.invalidateQueries({ queryKey: ["devices"] });
      void cache.invalidateQueries({ queryKey: ["phrases"] });
      void cache.invalidateQueries({ queryKey: ["activities"] });
    },
    onError: shownInline,
  });
  const faultOf = useFault();

  if (set.isError) {
    return (
      <>
        <PageHeader title={t("title")} />
        <Failed onRetry={() => void set.refetch()} error={set.error} back={{ href: "/command-sets", label: t("title") }} />
      </>
    );
  }

  const refusal = save.error instanceof ApiError ? save.error : null;
  const typed = lines && !guided ? faultsIn(lines, (key, values) => t(key, values as never)) : {};
  const wrong = Object.keys(typed).length > 0;
  // The api's own refusal shows only for what the check while typing could not see.
  const faults = wrong || !refusal ? typed : faultsOf(refusal.code, refusal.fields, (key) => t(key));
  const lacking = guided ? (works?.length === 0 ? t("worksNone") : null) : wrong ? t("fixFirst") : lines !== null && !complete(lines) ? t("fillFirst") : null;
  const used = (held?.deviceCount ?? 0) > 0;
  const count = held ? (guided ? t("holdsWork", { count: held.activityCount }) : t("holdsCommands", { count: held.commandCount })) : "";

  return (
    <>
      <PageHeader
        title={held?.name ?? t("title")}
        description={held ? [count, t("editedAt", { at: format.dateTime(new Date(held.updatedAt), "medium") }), held.note].filter(Boolean).join(" · ") : undefined}
        meta={held ? <StatePill>{t(`kind_${held.kind}`)}</StatePill> : undefined}
        actions={
          held && !dirty ? (
            <Button variant="primary" icon={PaperPlaneTiltIcon} onClick={() => setSending(true)}>
              {t("sendTo")}
            </Button>
          ) : undefined
        }
      />
      <PageLayout aside={held ? <UsedBy set={held} /> : undefined} extra={held ? <Care set={held} editing={dirty} /> : undefined}>
        <LayerCard>
          <LayerCard.Secondary className="justify-between">
            <span>{t(guided ? "worksTitle" : "linesTitle")}</span>
            {guided ? (
              <Link href="/activities/new" className="flex items-center gap-1 text-sm font-normal text-kumo-link hover:underline">
                <PlusIcon size={14} aria-hidden />
                {t("addWork")}
              </Link>
            ) : (
              <Switch size="sm" label={t("showIds")} checked={ids} onCheckedChange={setIds} />
            )}
          </LayerCard.Secondary>
          <LayerCard.Primary className="flex flex-col gap-4">
            {!held || !lines || !works ? (
              <SkeletonLine minWidth={40} maxWidth={90} />
            ) : guided ? (
              <Works picked={works} onChange={setWorks} disabled={save.isPending} />
            ) : (
              <CommandEditor
                lines={lines}
                onChange={(next) => {
                  setLines(next);
                  save.reset();
                }}
                faults={faults}
                ids={ids}
                disabled={save.isPending}
              />
            )}
            {save.isError && Object.keys(faults).length === 0 ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(save.error)} /> : null}
          </LayerCard.Primary>
        </LayerCard>
      </PageLayout>

      {dirty && held ? (
        <BottomBar pinned className="justify-end">
          <span className={lacking ? "me-auto min-w-0 text-sm text-kumo-danger" : "me-auto min-w-0 text-sm text-kumo-subtle"}>{lacking ?? t("unsaved")}</span>
          <Button
            variant="secondary"
            disabled={save.isPending}
            onClick={() => {
              save.reset();
              setLines(linesOf(held));
              setWorks(held.activities.map((one) => one.id));
            }}
          >
            {t("discard")}
          </Button>
          <Button variant={used ? "secondary" : "primary"} loading={save.isPending} disabled={lacking !== null} onClick={() => save.mutate(undefined, { onSuccess: () => notify.done(t("saved")) })}>
            {t("save")}
          </Button>
          {used ? (
            <Button variant="primary" icon={PaperPlaneTiltIcon} disabled={lacking !== null || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: () => setSending(true) })}>
              {t("saveAndSend")}
            </Button>
          ) : null}
        </BottomBar>
      ) : null}
      {held && sending ? <SendToBoards set={held} onClose={() => setSending(false)} /> : null}
    </>
  );
}

/** The boards that use the set, each at its step of the last send, and one button for those left on an older edit. */
function UsedBy({ set }: { set: CommandSetDetail }) {
  const t = useTranslations("commands");
  const cache = useQueryClient();
  const notify = useNotify();
  const resend = useMutation({
    mutationFn: () => api<unknown>(`/command-sets/${set.id}/send-behind`, { method: "POST" }),
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: ["command-sets"] });
      void cache.invalidateQueries({ queryKey: ["devices"] });
    },
    onError: notify.failed,
  });
  return (
    <AsideCard title={t("usedBy", { count: set.deviceCount })}>
      {set.devices.length === 0 ? (
        <p className="m-0 text-sm text-pretty text-kumo-subtle">{t("usedByNone")}</p>
      ) : (
        <div className="flex flex-col gap-3">
          <ul className="-mx-2 -my-1 m-0 flex list-none flex-col p-0">
            {set.devices.map((one) => (
              <li key={one.deviceId}>
                <Link href={`/devices/${one.deviceId}`} className="flex min-h-11 items-center justify-between gap-3 rounded-md px-2 py-1.5 hover:bg-kumo-tint">
                  <DeviceCell row={one} />
                  <SetStatePill state={one.state} online={one.online} clips={one.clips} />
                </Link>
              </li>
            ))}
          </ul>
          {set.behindCount > 0 ? (
            <Button variant="primary" size="sm" icon={PaperPlaneTiltIcon} className="self-start" loading={resend.isPending} onClick={() => resend.mutate()}>
              {t("sendBehind", { count: set.behindCount })}
            </Button>
          ) : null}
          {set.deviceCount > set.devices.length ? (
            <Link href={`/devices?commandSetId=${set.id}`} className="text-sm text-kumo-link hover:underline">
              {t("seeBoards", { count: set.deviceCount })}
            </Link>
          ) : null}
        </div>
      )}
    </AsideCard>
  );
}

/** The kinds of work to take into the set, ticked from all there are; each opens to its own page (KEHOACH 10.17). */
function Works({ picked, onChange, disabled }: { picked: string[]; onChange: (next: string[]) => void; disabled: boolean }) {
  const t = useTranslations("commands");
  const activities = useTranslations("activities");
  const all = useActivities();
  const words = useActionWords();
  if (!all.data) {
    return <SkeletonLine minWidth={40} maxWidth={90} />;
  }
  return (
    <>
      <ul className="-my-2 m-0 flex list-none flex-col divide-y divide-kumo-hairline p-0">
        {all.data.rows.map((one) => {
          const fixed = one.key === JOURNAL_OTHER_KEY;
          const on = fixed || picked.includes(one.id);
          return (
            <li key={one.id} className="flex items-center gap-3 py-3">
              <Checkbox checked={on} disabled={disabled || fixed} aria-label={one.name} onCheckedChange={() => onChange(on ? picked.filter((id) => id !== one.id) : [...picked, one.id])} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className={on ? "font-medium" : "font-medium text-kumo-subtle"}>{one.name}</span>
                <span className="text-sm text-pretty text-kumo-subtle">{`${activities("saying", { phrase: one.phrase })} · ${one.actions.map(words).join(" → ")}`}</span>
                {fixed ? <span className="text-sm text-pretty text-kumo-subtle">{t("workFixedHint")}</span> : null}
              </span>
              <Link href={`/activities/${one.id}`} className="shrink-0 text-sm text-kumo-link hover:underline">
                {t("openWork")}
              </Link>
            </li>
          );
        })}
      </ul>
      <p className="m-0 border-t border-kumo-hairline pt-3 text-sm text-pretty text-kumo-subtle">{t("worksHeard")}</p>
    </>
  );
}

/** Rename and delete, the two things done to a set as a whole; both wait while edits are unsaved. */
function Care({ set, editing }: { set: CommandSetDetail; editing: boolean }) {
  const t = useTranslations("commands");
  const common = useTranslations("common");
  const faultOf = useFault();
  const router = useRouter();
  const cache = useQueryClient();
  const notify = useNotify();
  const [renaming, setRenaming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const remove = useMutation({
    mutationFn: () => api<void>(`/command-sets/${set.id}`, { method: "DELETE" }),
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: ["command-sets"] });
      notify.done(t("deleted", { name: set.name }));
      router.replace("/command-sets");
    },
    onError: shownInline,
  });
  return (
    <AsideCard title={t("careTitle")}>
      <div className="flex flex-col gap-2">
        <Button variant="secondary" icon={PencilSimpleIcon} className="w-full justify-start" disabled={editing} onClick={() => setRenaming(true)}>
          {t("rename")}
        </Button>
        <Button variant="secondary-destructive" icon={TrashIcon} className="w-full justify-start" disabled={editing || set.deviceCount > 0} onClick={() => setRemoving(true)}>
          {t("delete")}
        </Button>
        {set.deviceCount > 0 ? <p className="m-0 text-sm text-pretty text-kumo-subtle">{t("deleteInUse")}</p> : null}
      </div>
      {renaming ? <RenameSet set={set} open onOpenChange={setRenaming} /> : null}
      <LayerDialog.Alert open={removing} onOpenChange={setRemoving} dismissDisabled={remove.isPending}>
        <LayerDialog.Content closeLabel={common("close")}>
          <LayerDialog.Title>{t("deleteTitle", { name: set.name })}</LayerDialog.Title>
          <LayerDialog.Description>{t("deleteWarn")}</LayerDialog.Description>
          <LayerDialog.Body>
            <div className="flex flex-col gap-3">
              <p className="m-0 text-sm text-kumo-subtle">{set.kind === "ACTIVITIES" ? t("deleteBodyWork") : t("deleteBody", { count: set.commandCount })}</p>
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
    </AsideCard>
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
