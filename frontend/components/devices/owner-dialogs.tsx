"use client";

import { Banner, Input, LayerDialog, Select } from "@cloudflare/kumo";
import { WarningCircleIcon } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";

import { shownInline, useNotify } from "@/components/ui/notify";
import { api, ApiError } from "@/lib/api";
import { useFault } from "@/lib/fault";
import { reachOf } from "@/lib/format";
import { DEVICE_KEYS, type DeviceRow } from "@/lib/socket";

import { CHIP_NAME } from "./shared";

const NOBODY = "";
// The owner choice that leaves each board's owner as it is, beside "nobody" which clears it.
const KEEP = "keep";

interface Owner {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
}

/** Chip and board kind, set together; empty leaves the board's own value alone. */
function ChipFields({
  chip,
  board,
  onChip,
  onBoard,
  blank,
}: {
  chip: string;
  board: string;
  onChip: (next: string) => void;
  onBoard: (next: string) => void;
  /** What the empty chip choice reads as. */
  blank?: string;
}) {
  const t = useTranslations("devices");
  return (
    <div className="grid items-start gap-3 sm:grid-cols-2">
      <Select
        label={t("chip")}
        value={chip}
        onValueChange={(next) => onChip(String(next ?? ""))}
        items={{ "": blank ?? t("chipUnknown"), ...CHIP_NAME }}
        className="w-full"
      />
      <Input label={t("board")} description={t("boardHint")} value={board} onChange={(e) => onBoard(e.target.value)} />
    </div>
  );
}

function useOwnerItems(open: boolean): Record<string, string> {
  const t = useTranslations("devices");
  const owners = useQuery({ queryKey: ["devices", "owners"], queryFn: () => api<Owner[]>("/devices/owners"), enabled: open });
  return { [NOBODY]: t("ownerNone"), ...Object.fromEntries((owners.data ?? []).map((one) => [one.id, `${one.name} · ${reachOf(one)}`])) };
}

/** Take the chosen waiting boards in at once, with one owner for the batch if they belong to one user. */
export function AcceptDevices({
  chosen,
  open,
  onOpenChange,
  onDone,
}: {
  chosen: DeviceRow[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
}) {
  const t = useTranslations("devices");
  const common = useTranslations("common");
  const cache = useQueryClient();
  const notify = useNotify();
  const faultOf = useFault();
  const items = useOwnerItems(open);
  const [ownerId, setOwnerId] = useState(NOBODY);
  const [chip, setChip] = useState("");
  const [board, setBoard] = useState("");
  const accept = useMutation({
    mutationFn: () =>
      api<DeviceRow[]>("/devices/accept", {
        method: "POST",
        json: {
          deviceIds: chosen.map((one) => one.deviceId),
          ...(ownerId ? { ownerId } : {}),
          ...(chip ? { chip } : {}),
          ...(board.trim() ? { board: board.trim() } : {}),
        },
      }),
    onSuccess: (taken) => {
      void cache.invalidateQueries({ queryKey: ["devices"] });
      notify.done(t("accepted", { count: taken.length }));
      onDone();
      onOpenChange(false);
    },
    onError: shownInline,
  });
  return (
    <LayerDialog.Root open={open} onOpenChange={onOpenChange} dismissDisabled={accept.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("acceptTitle", { count: chosen.length })}</LayerDialog.Title>
        <LayerDialog.Description>{t("acceptLead")}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            <p className="m-0 line-clamp-3 font-mono text-sm text-kumo-subtle">{chosen.map((one) => one.deviceId).join(", ")}</p>
            <Select label={t("owner")} value={ownerId} onValueChange={(next) => setOwnerId(String(next ?? NOBODY))} items={items} className="w-full" />
            <ChipFields chip={chip} board={board} onChip={setChip} onBoard={setBoard} />
            {accept.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(accept.error)} /> : null}
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary loading={accept.isPending} onClick={() => accept.mutate()}>
            {t("accept", { count: chosen.length })}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}

/** Rename a board and set or clear its owner. */
export function EditDevice({ device, open, onOpenChange }: { device: DeviceRow; open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useTranslations("devices");
  const common = useTranslations("common");
  const cache = useQueryClient();
  const notify = useNotify();
  const faultOf = useFault();
  const items = useOwnerItems(open);
  const [name, setName] = useState(device.name ?? "");
  const [ownerId, setOwnerId] = useState(device.owner?.id ?? NOBODY);
  const [chip, setChip] = useState(device.chip ?? "");
  const [board, setBoard] = useState(device.board ?? "");
  const save = useMutation({
    mutationFn: () =>
      api<DeviceRow>(`/devices/${device.deviceId}`, {
        method: "PATCH",
        json: {
          name: name.trim() || null,
          ownerId: ownerId || null,
          ...(chip ? { chip } : {}),
          ...(board.trim() ? { board: board.trim() } : {}),
        },
      }),
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: DEVICE_KEYS.one(device.deviceId) });
      void cache.invalidateQueries({ queryKey: DEVICE_KEYS.lists });
      void cache.invalidateQueries({ queryKey: DEVICE_KEYS.counts });
      notify.done(t("saved"));
      onOpenChange(false);
    },
    onError: shownInline,
  });
  return (
    <LayerDialog.Root open={open} onOpenChange={onOpenChange} dismissDisabled={save.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("editTitle")}</LayerDialog.Title>
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            <Input label={t("name")} value={name} onChange={(e) => setName(e.target.value)} />
            <Select label={t("owner")} value={ownerId} onValueChange={(next) => setOwnerId(String(next ?? NOBODY))} items={items} className="w-full" />
            <ChipFields chip={chip} board={board} onChip={setChip} onBoard={setBoard} />
            {save.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(save.error)} /> : null}
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary loading={save.isPending} onClick={() => save.mutate()}>
            {t("save")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}

/** Give the chosen boards one owner, chip or board kind; a field left as it is changes nothing (KEHOACH 10.6). */
export function EditDevices({
  chosen,
  open,
  onOpenChange,
  onDone,
}: {
  chosen: DeviceRow[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
}) {
  const t = useTranslations("devices");
  const common = useTranslations("common");
  const cache = useQueryClient();
  const notify = useNotify();
  const faultOf = useFault();
  const owners = useOwnerItems(open);
  const [ownerId, setOwnerId] = useState(KEEP);
  const [chip, setChip] = useState("");
  const [board, setBoard] = useState("");
  const unchanged = ownerId === KEEP && !chip && !board.trim();
  const save = useMutation({
    mutationFn: () =>
      api<{ updated: string[] }>("/devices/update-many", {
        method: "POST",
        json: {
          deviceIds: chosen.map((one) => one.deviceId),
          ...(ownerId === KEEP ? {} : { ownerId: ownerId || null }),
          ...(chip ? { chip } : {}),
          ...(board.trim() ? { board: board.trim() } : {}),
        },
      }),
    onSuccess: (done) => {
      void cache.invalidateQueries({ queryKey: ["devices"] });
      notify.done(t("savedMany", { count: done.updated.length }));
      onDone();
      onOpenChange(false);
    },
    onError: shownInline,
  });
  return (
    <LayerDialog.Root open={open} onOpenChange={onOpenChange} dismissDisabled={save.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("editManyTitle", { count: chosen.length })}</LayerDialog.Title>
        <LayerDialog.Description>{t("editManyLead")}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            <p className="m-0 line-clamp-3 font-mono text-sm text-kumo-subtle">{chosen.map((one) => one.deviceId).join(", ")}</p>
            <Select
              label={t("owner")}
              value={ownerId}
              onValueChange={(next) => setOwnerId(String(next ?? KEEP))}
              items={{ [KEEP]: t("keepAsIs"), ...owners }}
              className="w-full"
            />
            <ChipFields chip={chip} board={board} onChip={setChip} onBoard={setBoard} blank={t("keepAsIs")} />
            {save.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(save.error)} /> : null}
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary loading={save.isPending} disabled={unchanged} onClick={() => save.mutate()}>
            {t("editManySubmit", { count: chosen.length })}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}

interface ClaimLinkView {
  url: string;
  expiresAt: string;
}

async function copied(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Plain HTTP on the LAN has no clipboard API; a selected box still copies.
    const box = document.createElement("textarea");
    box.value = text;
    box.setAttribute("readonly", "");
    box.className = "fixed opacity-0";
    document.body.append(box);
    box.select();
    const done = document.execCommand("copy");
    box.remove();
    return done;
  }
}

/** A one-use claim link for whoever receives a board with no owner, made only on a press: a new one stops the last (KEHOACH 10.6). */
export function ClaimLink({ device, open, onOpenChange }: { device: DeviceRow; open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useTranslations("devices");
  const common = useTranslations("common");
  const format = useFormatter();
  const faultOf = useFault();
  const notify = useNotify();
  const make = useMutation({
    mutationFn: () => api<ClaimLinkView>("/claims/link", { method: "POST", json: { deviceId: device.deviceId } }),
    onError: shownInline,
  });
  const made = make.data;
  const copy = async (url: string) => {
    if (await copied(url)) {
      notify.done(t("claimLinkCopied"));
    } else {
      notify.failed(t("claimLinkCopyFailed"));
    }
  };
  return (
    <LayerDialog.Root open={open} onOpenChange={onOpenChange} dismissDisabled={make.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("claimLinkTitle")}</LayerDialog.Title>
        <LayerDialog.Description>{t("claimLinkLead")}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-3">
            {made ? (
              <>
                <Input
                  label={t("claimLinkTitle")}
                  readOnly
                  value={made.url}
                  onFocus={(event) => event.currentTarget.select()}
                  className="w-full font-mono text-sm"
                />
                <p className="m-0 text-sm text-kumo-subtle">
                  {t("claimLinkExpires", { at: format.dateTime(new Date(made.expiresAt), { dateStyle: "medium", timeStyle: "short" }) })}
                </p>
              </>
            ) : (
              <p className="m-0 text-sm text-kumo-subtle">{t("claimLinkReplace")}</p>
            )}
            {make.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(make.error)} /> : null}
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={made ? common("close") : common("cancel")}>
          <LayerDialog.Actions.Primary loading={make.isPending} onClick={() => (made ? void copy(made.url) : make.mutate())}>
            {made ? t("claimLinkCopy") : t("claimLinkMake")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}

/** SET_CONFIG of one key: the board applies and keeps it without a word, and reports a refusal as an event (KEHOACH 7.3). */
export function SetConfig({ device, open, onOpenChange }: { device: DeviceRow; open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useTranslations("devices");
  const common = useTranslations("common");
  const notify = useNotify();
  const faultOf = useFault();
  const [key, setKey] = useState("");
  const [value, setValue] = useState("");
  const number = Number(value);
  const ready = key.trim() !== "" && value.trim() !== "" && Number.isInteger(number);
  const send = useMutation({
    mutationFn: () => api<{ sentAt: string }>(`/devices/${device.deviceId}/config`, { method: "POST", json: { key: key.trim(), value: number } }),
    onSuccess: () => {
      notify.done(t("sentConfig", { key: key.trim(), value: number }), t("sentHint"));
      onOpenChange(false);
    },
    onError: shownInline,
  });
  const refused = send.error instanceof ApiError && send.error.code === "VALIDATION_FAILED" ? send.error.fields : [];
  return (
    <LayerDialog.Root open={open} onOpenChange={onOpenChange} dismissDisabled={send.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("configTitle")}</LayerDialog.Title>
        <LayerDialog.Description>{t("configLead")}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            {device.online ? null : <Banner variant="alert" icon={<WarningCircleIcon weight="fill" />} title={t("configOffline")} />}
            <Input
              label={t("configKey")}
              description={t("configKeyHint")}
              error={refused.includes("key") ? t("configKeyInvalid") : undefined}
              autoCapitalize="none"
              spellCheck={false}
              className="w-full font-mono"
              value={key}
              onChange={(event) => setKey(event.target.value)}
            />
            <Input
              label={t("configValue")}
              type="number"
              inputMode="numeric"
              step={1}
              className="w-full"
              value={value}
              onChange={(event) => setValue(event.target.value)}
            />
            {send.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(send.error)} /> : null}
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary loading={send.isPending} disabled={!ready || !device.online} onClick={() => send.mutate()}>
            {t("configSubmit")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}
