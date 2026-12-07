"use client";

import { Banner, Button, LayerDialog } from "@cloudflare/kumo";
import type { Icon as IconType } from "@phosphor-icons/react";
import { WarningCircleIcon } from "@phosphor-icons/react";
import { useMutation, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { shownInline, useNotify } from "@/components/ui/notify";
import { useDeskOnly } from "@/components/ui/page";
import { api } from "@/lib/api";
import { useCodeWords, useFault } from "@/lib/fault";

// The api's BATCH_MAX: the most ids one many-row route takes.
export const BATCH_MAX = 500;

/** What a many-row route answers (KEHOACH 10.12): how many it did, and each id it left with the refusal's code. */
export interface BatchResult {
  done: number;
  skipped: { id: string; reason: string }[];
}

interface Confirm {
  title: string;
  warn: string;
  action: string;
}

interface Props {
  /** The many-row route, as `/phrases/state-many`. */
  path: string;
  ids: string[];
  /** Fields sent beside the ids, as `{ active: false }`. */
  extra?: Record<string, unknown>;
  label: string;
  icon?: IconType;
  variant?: "primary" | "secondary" | "secondary-destructive";
  /** Asked before a batch that cannot be undone; without it the batch runs on the click. */
  confirm?: Confirm;
  /** A deletion at scale, which a phone does not run (KEHOACH 10.12). */
  desk?: boolean;
  invalidate: QueryKey[];
  said: (done: number) => string;
  onDone?: () => void;
}

/** One action of a list's selection bar: sends the chosen ids, then says how many were done and why any were left. */
export function BatchButton({ path, ids, extra, label, icon, variant = "secondary", confirm, desk, invalidate, said, onDone }: Props) {
  const t = useTranslations("batch");
  const common = useTranslations("common");
  const cache = useQueryClient();
  const notify = useNotify();
  const words = useCodeWords();
  const faultOf = useFault();
  const [asking, setAsking] = useState(false);
  const deskOnly = useDeskOnly(confirm?.title ?? label, t("deskOnly"));
  const batch = useMutation({
    mutationFn: () => api<BatchResult>(path, { method: "POST", json: { ids, ...extra } }),
    onSuccess: (result) => {
      for (const key of invalidate) {
        void cache.invalidateQueries({ queryKey: key });
      }
      const reasons = new Map<string, number>();
      for (const one of result.skipped) {
        reasons.set(one.reason, (reasons.get(one.reason) ?? 0) + 1);
      }
      const left = [...reasons].map(([reason, count]) => t("left", { count, reason: words(reason) })).join(" · ");
      if (result.done === 0 && left) {
        notify.failed(left);
      } else {
        notify.done(said(result.done), left || undefined);
      }
      setAsking(false);
      onDone?.();
    },
    onError: confirm ? shownInline : notify.failed,
  });
  const start = () => (confirm ? setAsking(true) : batch.mutate());
  return (
    <>
      <Button
        variant={variant}
        icon={icon}
        loading={!confirm && batch.isPending}
        disabled={ids.length === 0}
        onClick={() => (desk ? deskOnly.run(start) : start())}
      >
        {label}
      </Button>
      {desk ? deskOnly.sheet : null}
      {confirm ? (
        <LayerDialog.Alert
          open={asking}
          onOpenChange={(open) => {
            if (!open) {
              batch.reset();
              setAsking(false);
            }
          }}
          dismissDisabled={batch.isPending}
        >
          <LayerDialog.Content closeLabel={common("close")}>
            <LayerDialog.Title>{confirm.title}</LayerDialog.Title>
            <LayerDialog.Description>{confirm.warn}</LayerDialog.Description>
            <LayerDialog.Body>
              {batch.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(batch.error)} /> : <span />}
            </LayerDialog.Body>
            <LayerDialog.Actions dismissLabel={common("cancel")}>
              <LayerDialog.Actions.Primary variant="destructive" loading={batch.isPending} onClick={() => batch.mutate()}>
                {confirm.action}
              </LayerDialog.Actions.Primary>
            </LayerDialog.Actions>
          </LayerDialog.Content>
        </LayerDialog.Alert>
      ) : null}
    </>
  );
}
