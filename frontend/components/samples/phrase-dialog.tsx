"use client";

import { Banner, Button, Input, LayerDialog, Textarea } from "@cloudflare/kumo";
import { PowerIcon, TrashIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { PHRASE_KEYS, type PhraseRow } from "@/components/samples/shared";
import { BATCH_MAX } from "@/components/tables/batch";
import { shownInline, useNotify } from "@/components/ui/notify";
import { api } from "@/lib/api";
import { useFault } from "@/lib/fault";

/** What the dialog is opened for: a new wake word, look-alikes of one, or a phrase already there. */
export type PhraseTask = { add: "WAKE" } | { add: "WAKE_NEAR"; wake: { id: string; text: string } } | { edit: PhraseRow };

interface Added {
  added: number;
  kept: number;
}

/** Wake words and their look-alikes are kept by hand, one a line; commands follow the sets and are never typed here
 *  (KEHOACH 10.7). */
export function PhraseDialog({ task, onClose }: { task: PhraseTask; onClose: () => void }) {
  const t = useTranslations("phrases");
  const common = useTranslations("common");
  const cache = useQueryClient();
  const notify = useNotify();
  const faultOf = useFault();
  const held = "edit" in task ? task.edit : null;
  const near = "add" in task && task.add === "WAKE_NEAR" ? task.wake : null;
  const [text, setText] = useState(held?.text ?? "");
  const lines = held ? [text.trim()].filter(Boolean) : text.split("\n").map((one) => one.trim()).filter(Boolean);
  const tooMany = lines.length > BATCH_MAX;
  // A phrase somebody has read keeps its words, so its samples keep what was asked of them.
  const locked = (held?.samples ?? 0) > 0;
  const run = useMutation({
    mutationFn: async (what: "save" | "toggle" | "remove") => {
      if (held && what === "remove") {
        await api<void>(`/phrases/${held.id}`, { method: "DELETE" });
        return t("removed", { text: held.text });
      }
      if (held) {
        await api<PhraseRow>(`/phrases/${held.id}`, { method: "PATCH", json: what === "toggle" ? { active: !held.active } : { text } });
        return what === "save" ? t("saved", { text: text.trim() }) : t(held.active ? "turnedOff" : "turnedOn", { text: held.text });
      }
      const made = await api<Added>("/phrases/many", { method: "POST", json: { kind: near ? "WAKE_NEAR" : "WAKE", texts: lines, ...(near ? { wakeId: near.id } : {}) } });
      return t("added", { added: made.added, kept: made.kept });
    },
    onSuccess: (said) => {
      void cache.invalidateQueries({ queryKey: PHRASE_KEYS.all });
      notify.done(said);
      onClose();
    },
    onError: shownInline,
  });
  const title = held ? t(held.kind === "WAKE" ? "editWake" : "editNear") : near ? t("addNearOf", { wake: near.text }) : t("addWake");
  const lead = held ? (locked ? t("lockedLead", { count: held.samples }) : t("editLead")) : near ? t("addNearLead") : t("addWakeLead");
  return (
    <LayerDialog.Root open onOpenChange={(open) => (open ? null : onClose())} dismissDisabled={run.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{title}</LayerDialog.Title>
        <LayerDialog.Description>{lead}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            {held ? (
              <Input label={t("text")} value={text} disabled={locked || run.isPending} onChange={(event) => setText(event.target.value)} />
            ) : (
              <Textarea
                label={t("texts")}
                description={tooMany ? t("textsTooMany", { max: BATCH_MAX }) : undefined}
                placeholder={near ? t("nearExample") : t("wakeExample")}
                rows={near ? 6 : 3}
                value={text}
                onChange={(event) => setText(event.target.value)}
              />
            )}
            {held ? (
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" size="sm" icon={PowerIcon} disabled={run.isPending} onClick={() => run.mutate("toggle")}>
                  {held.active ? t("turnOff") : t("turnOn")}
                </Button>
                {locked ? null : (
                  <Button variant="secondary-destructive" size="sm" icon={TrashIcon} disabled={run.isPending} onClick={() => run.mutate("remove")}>
                    {t("remove")}
                  </Button>
                )}
              </div>
            ) : null}
            {run.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(run.error)} /> : null}
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary
            loading={run.isPending && run.variables === "save"}
            disabled={lines.length === 0 || tooMany || run.isPending || (held !== null && (locked || text.trim() === held.text))}
            onClick={() => run.mutate("save")}
          >
            {held ? t("save") : t("addMany", { count: lines.length })}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}
