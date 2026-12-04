"use client";

import { Banner, LayerDialog, Select } from "@cloudflare/kumo";
import { WarningCircleIcon } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { shownInline, useNotify } from "@/components/ui/notify";
import { api } from "@/lib/api";
import { useFault } from "@/lib/fault";
import type { Page } from "@/lib/socket";

import type { CommandSetRow } from "./command-editor";

// Sets are few; the picker opens with all of them up to the api's largest page.
const kSetsShown = 200;

/** The sets to pick from, shared by every place that sends one. */
export function useCommandSets(enabled = true) {
  return useQuery({
    queryKey: ["command-sets", "pick"],
    enabled,
    queryFn: () => api<Page<CommandSetRow>>(`/command-sets?take=${kSetsShown}`),
  });
}

/** Pick a command set and send it to the boards given, retained on their down/commands (KEHOACH 10.6). */
export function SendSet({
  deviceIds,
  current,
  open,
  onOpenChange,
  onDone,
}: {
  deviceIds: string[];
  current?: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone?: () => void;
}) {
  const t = useTranslations("commands");
  const common = useTranslations("common");
  const cache = useQueryClient();
  const notify = useNotify();
  const faultOf = useFault();
  const sets = useCommandSets(open);
  const [picked, setPicked] = useState(current ?? "");
  const chosen = picked || sets.data?.rows[0]?.id || "";
  const send = useMutation({
    mutationFn: () => api<{ sent: string[] }>(`/command-sets/${chosen}/send`, { method: "POST", json: { deviceIds } }),
    onSuccess: (done) => {
      void cache.invalidateQueries({ queryKey: ["devices"] });
      void cache.invalidateQueries({ queryKey: ["command-sets"] });
      notify.done(t("sent", { count: done.sent.length }), t("sentHint"));
      onDone?.();
      onOpenChange(false);
    },
    onError: shownInline,
  });
  return (
    <LayerDialog.Root open={open} onOpenChange={onOpenChange} dismissDisabled={send.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("sendTitle", { count: deviceIds.length })}</LayerDialog.Title>
        <LayerDialog.Description>{t("sendLead")}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            <p className="m-0 line-clamp-3 font-mono text-sm text-kumo-subtle">{deviceIds.join(", ")}</p>
            <Select
              label={t("set")}
              value={chosen}
              onValueChange={(next) => setPicked(String(next ?? ""))}
              items={Object.fromEntries((sets.data?.rows ?? []).map((one) => [one.id, t("setChoice", { name: one.name, count: one.commandCount })]))}
              className="w-full"
            />
            {send.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(send.error)} /> : null}
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary loading={send.isPending} disabled={!chosen} onClick={() => send.mutate()}>
            {t("send", { count: deviceIds.length })}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}
