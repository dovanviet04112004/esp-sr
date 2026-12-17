"use client";

import { Banner, LayerDialog, Radio } from "@cloudflare/kumo";
import { WarningCircleIcon } from "@phosphor-icons/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { useActivityOptions, type ActivityOption } from "@/components/activities/shared";
import { shownInline, useNotify } from "@/components/ui/notify";
import { useFault } from "@/lib/fault";
import { CAPTURE_KEYS, ENTRY_KEYS } from "@/lib/socket";

/** The one kind of work whose pictures ask for something these captures show; none when there is no such one or several. */
export function suggestedFor(seen: string[], options: ActivityOption[]): string | null {
  const fitting = options.filter((one) => one.objects.some((name) => seen.includes(name)));
  return fitting.length === 1 ? (fitting[0]?.id ?? null) : null;
}

/** Pick a kind of work, for captures that belong to none or for an entry whose name was misheard (KEHOACH 10.17). */
export function PickActivity({
  title,
  lead,
  action,
  seen,
  current,
  send,
  onClose,
}: {
  title: string;
  lead: string;
  action: string;
  /** The classes the captures show, for the one kind of work they point at. */
  seen: string[];
  current?: string | null;
  /** Does it and answers what to say. */
  send: (activityId: string) => Promise<string>;
  onClose: () => void;
}) {
  const t = useTranslations("journal");
  const common = useTranslations("common");
  const cache = useQueryClient();
  const notify = useNotify();
  const faultOf = useFault();
  const options = useActivityOptions();
  const rows = (options.data ?? []).filter((one) => one.id !== current);
  const suggested = suggestedFor(seen, rows);
  const [picked, setPicked] = useState<string | null>(null);
  const chosen = picked ?? suggested ?? "";
  const save = useMutation({
    mutationFn: () => send(chosen),
    onSuccess: (said) => {
      void cache.invalidateQueries({ queryKey: ENTRY_KEYS.all });
      void cache.invalidateQueries({ queryKey: CAPTURE_KEYS.all });
      notify.done(said);
      onClose();
    },
    onError: shownInline,
  });
  return (
    <LayerDialog.Root open onOpenChange={(open) => (open ? null : onClose())} dismissDisabled={save.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{title}</LayerDialog.Title>
        <LayerDialog.Description>{lead}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            <Radio.Group legend={t("pickLegend")} value={chosen} onValueChange={(next) => setPicked(String(next))}>
              {rows.map((one) => (
                <Radio.Item key={one.id} value={one.id} label={one.id === suggested ? t("pickSuggested", { name: one.name }) : one.name} />
              ))}
            </Radio.Group>
            {options.data && rows.length === 0 ? <p className="m-0 text-kumo-subtle">{t("pickNone")}</p> : null}
            {save.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(save.error)} /> : null}
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary loading={save.isPending} disabled={chosen === ""} onClick={() => save.mutate()}>
            {action}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}
