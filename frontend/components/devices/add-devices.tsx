"use client";

import { Banner, Input, LayerDialog, Select, Textarea } from "@cloudflare/kumo";
import { CheckCircleIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { api } from "@/lib/api";
import { useFault } from "@/lib/fault";

import { CHIP_NAME, CHIPS } from "./shared";
import { shownInline } from "@/components/ui/notify";

// The deviceId pattern of contracts/schema/status.schema.json: a board's broker username.
const DEVICE_ID = /^[A-Za-z0-9_-]{4,32}$/;
const BOARD = /^[A-Za-z0-9_-]{1,16}$/;

interface Entry {
  deviceId: string;
  name?: string;
  owner?: string;
  chip?: string;
  board?: string;
}

interface Invalid {
  deviceId: string;
  code: "INVALID" | "CHIP";
}

interface Outcome {
  added: string[];
  refused: { deviceId: string; code: string }[];
}

// One line each: id, name, the owner's email or phone, chip, board; a header line or a blank one is skipped.
function linesOf(text: string): { entries: Entry[]; invalid: Invalid[] } {
  const entries: Entry[] = [];
  const invalid: Invalid[] = [];
  for (const line of text.split(/\r?\n/)) {
    const [deviceId = "", name = "", owner = "", chip = "", board = ""] = line.split(",").map((part) => part.trim());
    if (deviceId === "" || deviceId.toLowerCase() === "deviceid") {
      continue;
    }
    if (!DEVICE_ID.test(deviceId) || (board !== "" && !BOARD.test(board))) {
      invalid.push({ deviceId, code: "INVALID" });
      continue;
    }
    if (chip !== "" && !(CHIPS as readonly string[]).includes(chip.toLowerCase())) {
      invalid.push({ deviceId, code: "CHIP" });
      continue;
    }
    entries.push({
      deviceId,
      ...(name ? { name } : {}),
      ...(owner ? { owner } : {}),
      ...(chip ? { chip: chip.toLowerCase() } : {}),
      ...(board ? { board } : {}),
    });
  }
  return { entries, invalid };
}

/** One board or a pasted CSV list into the registry; each refused line says why (KEHOACH 10.6). */
export function AddDevices({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useTranslations("devices");
  const common = useTranslations("common");
  const cache = useQueryClient();
  const [deviceId, setDeviceId] = useState("");
  const [name, setName] = useState("");
  const [owner, setOwner] = useState("");
  const [chip, setChip] = useState("");
  const [board, setBoard] = useState("");
  const [csv, setCsv] = useState("");
  const [outcome, setOutcome] = useState<(Outcome & { invalid: Invalid[] }) | null>(null);
  const typed = [deviceId, name, owner, chip, board].map((part) => part.trim().replaceAll(",", " ")).join(",");
  const one = deviceId.trim() ? linesOf(typed) : { entries: [], invalid: [] };
  const many = linesOf(csv);
  const entries = [...one.entries, ...many.entries];
  const invalid = [...one.invalid, ...many.invalid];

  const faultOf = useFault();
  const add = useMutation({
    mutationFn: () => api<Outcome>("/devices", { method: "POST", json: { items: entries } }),
    onSuccess: (result) => {
      setOutcome({ ...result, invalid });
      setDeviceId("");
      setName("");
      setOwner("");
      setChip("");
      setBoard("");
      setCsv("");
      void cache.invalidateQueries({ queryKey: ["devices"] });
    },
    onError: shownInline,
  });

  function close(next: boolean) {
    if (!next) {
      setOutcome(null);
      add.reset();
    }
    onOpenChange(next);
  }

  const refusals = [
    ...(outcome?.refused ?? []).map((one) => t("refusedLine", { deviceId: one.deviceId, reason: t(`refused_${one.code}` as "refused_DUPLICATE") })),
    ...(outcome?.invalid ?? []).map((one) =>
      t("refusedLine", { deviceId: one.deviceId, reason: t(one.code === "CHIP" ? "refused_CHIP" : "refused_INVALID") }),
    ),
  ];

  return (
    <LayerDialog.Root open={open} onOpenChange={close} dismissDisabled={add.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("addTitle")}</LayerDialog.Title>
        <LayerDialog.Description>{t("addLead")}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            {outcome ? (
              <Banner variant="default" icon={<CheckCircleIcon weight="fill" />} title={t("added", { count: outcome.added.length })} />
            ) : null}
            {refusals.length > 0 ? (
              <Banner
                variant="error"
                icon={<WarningCircleIcon weight="fill" />}
                description={
                  <ul className="m-0 list-none p-0">
                    {refusals.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                }
              />
            ) : null}
            {add.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(add.error)} /> : null}
            <Input label={t("deviceId")} description={t("deviceIdHint")} className="font-mono" value={deviceId} onChange={(e) => setDeviceId(e.target.value)} />
            <Input label={t("name")} value={name} onChange={(e) => setName(e.target.value)} />
            <Input label={t("ownerContact")} autoCapitalize="none" spellCheck={false} value={owner} onChange={(e) => setOwner(e.target.value)} />
            <div className="grid items-start gap-3 sm:grid-cols-2">
              <Select
                label={t("chip")}
                value={chip}
                onValueChange={(next) => setChip(String(next ?? ""))}
                items={{ "": t("chipUnknown"), ...CHIP_NAME }}
                className="w-full"
              />
              <Input label={t("board")} description={t("boardHint")} value={board} onChange={(e) => setBoard(e.target.value)} />
            </div>
            <Textarea label={t("csv")} description={t("csvHint")} rows={5} className="font-mono" value={csv} onChange={(e) => setCsv(e.target.value)} />
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("close")}>
          <LayerDialog.Actions.Primary loading={add.isPending} disabled={entries.length === 0} onClick={() => add.mutate()}>
            {t("addSubmit")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}
