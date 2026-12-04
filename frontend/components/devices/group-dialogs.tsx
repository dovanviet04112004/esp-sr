"use client";

import { Banner, Button, Input, LayerDialog, Radio, Select } from "@cloudflare/kumo";
import { PencilSimpleIcon, TrashIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { shownInline, useNotify } from "@/components/ui/notify";
import { AsideCard, Facts } from "@/components/ui/page";
import { api } from "@/lib/api";
import { useFault } from "@/lib/fault";

export interface GroupRow {
  id: string;
  name: string;
  boards: number;
  rules: number;
}

/** The query key of the groups; changing one rereads them and the device list. */
export const GROUP_KEYS = { all: ["device-groups"] as const };

/** Every board group, for the device list's filter and the rule dialog; staff only, as the api is (KEHOACH 10.5). */
export function useGroups(enabled = true) {
  return useQuery({ queryKey: GROUP_KEYS.all, queryFn: () => api<GroupRow[]>("/device-groups"), enabled });
}

function useReread() {
  const cache = useQueryClient();
  return () => {
    void cache.invalidateQueries({ queryKey: GROUP_KEYS.all });
    void cache.invalidateQueries({ queryKey: ["devices"] });
  };
}

/** Put the picked boards in a group, one there already or a new one named here. */
export function AddToGroup({ deviceIds, onClose, onDone }: { deviceIds: string[]; onClose: () => void; onDone: () => void }) {
  const t = useTranslations("devices");
  const common = useTranslations("common");
  const notify = useNotify();
  const faultOf = useFault();
  const reread = useReread();
  const groups = useGroups();
  const held = groups.data ?? [];
  const [fresh, setFresh] = useState(held.length === 0);
  const [groupId, setGroupId] = useState("");
  const [name, setName] = useState("");
  const save = useMutation({
    mutationFn: async () => {
      if (fresh) {
        const made = await api<GroupRow>("/device-groups", { method: "POST", json: { name: name.trim(), deviceIds } });
        return { name: made.name, changed: made.boards };
      }
      const added = await api<{ group: GroupRow; changed: number }>(`/device-groups/${groupId}/add`, { method: "POST", json: { deviceIds } });
      return { name: added.group.name, changed: added.changed };
    },
    onSuccess: (done) => {
      reread();
      notify.done(t("groupAdded", { count: done.changed, name: done.name }));
      onDone();
      onClose();
    },
    onError: shownInline,
  });
  const ready = fresh ? name.trim() !== "" : groupId !== "";
  return (
    <LayerDialog.Root open onOpenChange={(open) => (open ? null : onClose())} dismissDisabled={save.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("groupAddTitle", { count: deviceIds.length })}</LayerDialog.Title>
        <LayerDialog.Description>{t("groupAddLead")}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            {held.length > 0 ? (
              <Radio.Group legend={t("groupWhich")} value={fresh ? "new" : "old"} onValueChange={(next) => setFresh(next === "new")}>
                <Radio.Item value="old" label={t("groupOld")} />
                <Radio.Item value="new" label={t("groupNew")} />
              </Radio.Group>
            ) : null}
            {fresh ? (
              <Input label={t("groupName")} value={name} onChange={(event) => setName(event.target.value)} />
            ) : (
              <Select
                label={t("group")}
                value={groupId}
                placeholder={t("groupPick")}
                onValueChange={(next) => setGroupId(String(next ?? ""))}
                items={Object.fromEntries(held.map((one) => [one.id, t("groupItem", { name: one.name, count: one.boards })]))}
                className="w-full"
              />
            )}
            {save.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(save.error)} /> : null}
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary loading={save.isPending} disabled={!ready} onClick={() => save.mutate()}>
            {t("groupAddAct")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}

/** Take the picked boards out of the group the list is filtered to; they stay in the registry. */
export function useDropFromGroup(group: GroupRow | undefined, onDone: () => void) {
  const t = useTranslations("devices");
  const notify = useNotify();
  const reread = useReread();
  return useMutation({
    mutationFn: (deviceIds: string[]) =>
      api<{ group: GroupRow; changed: number }>(`/device-groups/${group?.id}/remove`, { method: "POST", json: { deviceIds } }),
    onSuccess: (done) => {
      reread();
      notify.done(t("groupDropped", { count: done.changed, name: done.group.name }));
      onDone();
    },
    onError: notify.failed,
  });
}

/** The right column's card of the group the list is filtered to: its boards, the rules watching it, rename and delete. */
export function GroupCard({ group, onGone }: { group: GroupRow; onGone: () => void }) {
  const t = useTranslations("devices");
  const [renaming, setRenaming] = useState(false);
  const [removing, setRemoving] = useState(false);
  return (
    <AsideCard title={t("groupCard", { name: group.name })}>
      <div className="flex flex-col gap-3">
        <Facts
          rows={[
            [t("groupBoards"), String(group.boards)],
            [t("groupRules"), String(group.rules)],
          ]}
        />
        <div className="flex flex-col">
          <Button variant="ghost" size="sm" icon={PencilSimpleIcon} className="justify-start" onClick={() => setRenaming(true)}>
            {t("groupRename")}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            icon={TrashIcon}
            className="justify-start text-kumo-danger"
            disabled={group.rules > 0}
            onClick={() => setRemoving(true)}
          >
            {t("groupRemove")}
          </Button>
          {group.rules > 0 ? <p className="m-0 px-2 text-sm text-kumo-subtle">{t("groupInUse")}</p> : null}
        </div>
      </div>
      {renaming ? <RenameGroup group={group} onClose={() => setRenaming(false)} /> : null}
      {removing ? <RemoveGroup group={group} onClose={() => setRemoving(false)} onGone={onGone} /> : null}
    </AsideCard>
  );
}

function RenameGroup({ group, onClose }: { group: GroupRow; onClose: () => void }) {
  const t = useTranslations("devices");
  const common = useTranslations("common");
  const notify = useNotify();
  const faultOf = useFault();
  const reread = useReread();
  const [name, setName] = useState(group.name);
  const save = useMutation({
    mutationFn: () => api<GroupRow>(`/device-groups/${group.id}`, { method: "PATCH", json: { name: name.trim() } }),
    onSuccess: (saved) => {
      reread();
      notify.done(t("groupRenamed", { name: saved.name }));
      onClose();
    },
    onError: shownInline,
  });
  return (
    <LayerDialog.Root open onOpenChange={(open) => (open ? null : onClose())} dismissDisabled={save.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("groupRename")}</LayerDialog.Title>
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            <Input label={t("groupName")} value={name} onChange={(event) => setName(event.target.value)} />
            {save.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(save.error)} /> : null}
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary
            loading={save.isPending}
            disabled={name.trim() === "" || name.trim() === group.name}
            onClick={() => save.mutate()}
          >
            {t("groupSave")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}

function RemoveGroup({ group, onClose, onGone }: { group: GroupRow; onClose: () => void; onGone: () => void }) {
  const t = useTranslations("devices");
  const common = useTranslations("common");
  const notify = useNotify();
  const reread = useReread();
  const remove = useMutation({
    mutationFn: () => api<void>(`/device-groups/${group.id}`, { method: "DELETE" }),
    onSuccess: () => {
      reread();
      notify.done(t("groupRemoved", { name: group.name }));
      onClose();
      onGone();
    },
    onError: notify.failed,
  });
  return (
    <LayerDialog.Alert open onOpenChange={(open) => (open ? null : onClose())} dismissDisabled={remove.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("groupRemoveTitle", { name: group.name })}</LayerDialog.Title>
        <LayerDialog.Description>{t("groupRemoveAsk", { count: group.boards })}</LayerDialog.Description>
        <LayerDialog.Body>
          <p className="m-0 text-sm text-kumo-subtle">{t("groupRemoveNote")}</p>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary variant="destructive" loading={remove.isPending} onClick={() => remove.mutate()}>
            {t("groupRemove")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Alert>
  );
}
