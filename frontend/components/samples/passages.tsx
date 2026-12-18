"use client";

import { Banner, Button, LayerCard, LayerDialog, Textarea } from "@cloudflare/kumo";
import { PencilSimpleIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { PHRASE_KEYS } from "@/components/samples/shared";
import { shownInline, useNotify } from "@/components/ui/notify";
import { Failed } from "@/components/ui/failed";
import { SkeletonLine } from "@/components/ui/skeleton";
import { api } from "@/lib/api";
import { useFault } from "@/lib/fault";

// The bounds of contracts/schema/enrol_text.schema.json: three passages, 400 characters each.
const kPassages = 3;
const kPassageChars = 400;

interface Passages {
  rows: { id: string; text: string }[];
  updatedAt: string | null;
}

const PASSAGE_KEY = [...PHRASE_KEYS.all, "passages"] as const;

/** The passages people read on their board's page to enrol their voice (KEHOACH 10.18): changed together here, and every
 *  board gets the new ones on its card with no firmware to flash. */
export function PassagesCard() {
  const t = useTranslations("passages");
  const held = useQuery({ queryKey: PASSAGE_KEY, queryFn: () => api<Passages>("/phrases/passages") });
  const [editing, setEditing] = useState(false);
  return (
    <LayerCard>
      <LayerCard.Secondary className="justify-between">
        <span>{t("title")}</span>
        <Button variant="ghost" size="sm" icon={PencilSimpleIcon} disabled={!held.data} onClick={() => setEditing(true)}>
          {t("edit")}
        </Button>
      </LayerCard.Secondary>
      <LayerCard.Primary className="flex flex-col gap-3">
        <p className="m-0 text-sm text-pretty text-kumo-subtle">{t("lead")}</p>
        {held.isError ? (
          <Failed onRetry={() => void held.refetch()} error={held.error} />
        ) : !held.data ? (
          <SkeletonLine minWidth={40} maxWidth={90} />
        ) : (
          <ol className="m-0 flex list-decimal flex-col gap-2 ps-5">
            {held.data.rows.map((one) => (
              <li key={one.id} className="leading-relaxed text-pretty">
                {one.text}
              </li>
            ))}
          </ol>
        )}
      </LayerCard.Primary>
      {editing && held.data ? <EditPassages held={held.data} onClose={() => setEditing(false)} /> : null}
    </LayerCard>
  );
}

function EditPassages({ held, onClose }: { held: Passages; onClose: () => void }) {
  const t = useTranslations("passages");
  const common = useTranslations("common");
  const cache = useQueryClient();
  const notify = useNotify();
  const faultOf = useFault();
  const [texts, setTexts] = useState(() => Array.from({ length: kPassages }, (_, at) => held.rows[at]?.text ?? ""));
  const filled = texts.map((one) => one.trim().replace(/\s+/g, " ")).filter((one) => one !== "");
  const save = useMutation({
    mutationFn: () => api<Passages>("/phrases/passages", { method: "PUT", json: { texts: filled } }),
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: PHRASE_KEYS.all });
      notify.done(t("saved"));
      onClose();
    },
    onError: shownInline,
  });
  const fits = filled.length > 0 && texts.every((one) => one.length <= kPassageChars);
  return (
    <LayerDialog.Root open onOpenChange={(open) => (open ? null : onClose())}>
      <LayerDialog.Content size="lg" closeLabel={common("close")}>
        <LayerDialog.Title>{t("editTitle")}</LayerDialog.Title>
        <LayerDialog.Description>{t("editLead")}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            {texts.map((text, at) => (
              <div key={at} className="flex flex-col gap-1">
                <Textarea
                  label={t("passage", { at: at + 1 })}
                  rows={4}
                  value={text}
                  onChange={(event) => setTexts((held) => held.map((one, place) => (place === at ? event.target.value : one)))}
                />
                <span className={text.length > kPassageChars ? "text-sm text-kumo-danger tabular-nums" : "text-sm text-kumo-subtle tabular-nums"}>
                  {t("chars", { count: text.length, max: kPassageChars })}
                </span>
              </div>
            ))}
            {save.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(save.error)} /> : null}
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary loading={save.isPending} disabled={!fits} onClick={() => save.mutate()}>
            {t("save")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}
