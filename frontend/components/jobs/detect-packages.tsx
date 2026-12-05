"use client";

import { Banner, Button, Input, LayerDialog, Meter, Select } from "@cloudflare/kumo";
import { FileZipIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import { useRef, useState } from "react";

import { shownInline, useNotify } from "@/components/ui/notify";
import { api, sendFile } from "@/lib/api";
import { useFault } from "@/lib/fault";
import type { Page } from "@/lib/socket";

/** A detect package as the api keeps it (KEHOACH 10.9). */
export interface DetectPackage {
  id: string;
  name: string;
  sha256: string;
  sizeBytes: number;
  unpackedBytes: number;
  classes: string[];
  images: { train: number; val: number; test: number };
  createdBy: string | null;
  createdAt: string;
}

export const PACKAGE_KEYS = { all: ["packages"] as const };
// The api's rule for a package's name, which is its folder under interim/detect/.
const PACKAGE_NAME = /^[a-z0-9_]{2,40}$/;
const NAME_MAX = 40;
const kListed = 50;
const kPercent = 100;
const BYTES_PER_MB = 1_048_576;

/** The packages uploaded so far, newest first. */
export function useDetectPackages() {
  return useQuery({ queryKey: PACKAGE_KEYS.all, queryFn: () => api<Page<DetectPackage>>(`/packages?take=${kListed}`) });
}

function nameOf(file: string): string {
  return file
    .replace(/\.zip$/i, "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, NAME_MAX);
}

/** Upload one package as a zip with model.pt and data/ at its root, the share sent shown as it goes (KEHOACH 10.9). */
export function UploadPackage({ onClose, onDone }: { onClose: () => void; onDone: (name: string) => void }) {
  const t = useTranslations("training");
  const common = useTranslations("common");
  const format = useFormatter();
  const notify = useNotify();
  const faultOf = useFault();
  const cache = useQueryClient();
  const picker = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState("");
  const [share, setShare] = useState(0);
  const named = PACKAGE_NAME.test(name);
  const send = useMutation({
    mutationFn: (zip: File) => sendFile<DetectPackage>(`/packages?name=${encodeURIComponent(name)}`, zip, "application/zip", setShare),
    onSuccess: (made) => {
      void cache.invalidateQueries({ queryKey: PACKAGE_KEYS.all });
      notify.done(t("packageUploaded", { name: made.name, classes: made.classes.length }));
      onDone(made.name);
      onClose();
    },
    onError: shownInline,
  });
  return (
    <LayerDialog.Root open onOpenChange={(open) => (open ? null : onClose())} dismissDisabled={send.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("packageUploadTitle")}</LayerDialog.Title>
        <LayerDialog.Description>{t("packageUploadLead")}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            <input
              ref={picker}
              type="file"
              accept=".zip,application/zip"
              className="sr-only"
              tabIndex={-1}
              onChange={(event) => {
                const chosen = event.target.files?.[0] ?? null;
                setFile(chosen);
                if (chosen && name === "") {
                  setName(nameOf(chosen.name));
                }
              }}
            />
            <div className="flex flex-wrap items-center gap-3">
              <Button variant="secondary" icon={FileZipIcon} disabled={send.isPending} onClick={() => picker.current?.click()}>
                {file ? t("packageOther") : t("packagePick")}
              </Button>
              {file ? (
                <span className="min-w-0 truncate text-sm text-kumo-subtle">
                  {file.name} · {format.number(file.size / BYTES_PER_MB, { maximumFractionDigits: 1 })} MB
                </span>
              ) : null}
            </div>
            <Input
              label={t("packageName")}
              description={name !== "" && !named ? t("packageNameBad") : t("packageNameHint")}
              className="font-mono"
              value={name}
              disabled={send.isPending}
              onChange={(event) => setName(event.target.value.toLowerCase())}
            />
            {send.isPending ? <Meter label={t("packageSending")} value={Math.round(share * kPercent)} /> : null}
            {send.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(send.error)} /> : null}
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary loading={send.isPending} disabled={!file || !named} onClick={() => file && send.mutate(file)}>
            {t("packageSend")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}

/** Which package a detect run reads: one uploaded, or the one detect.yaml names when none is picked. */
export function PackagePicker({ value, onChange }: { value: string; onChange: (name: string) => void }) {
  const t = useTranslations("training");
  const format = useFormatter();
  const packages = useDetectPackages();
  const rows = packages.data?.rows ?? [];
  const items = {
    "": t("packageOwn"),
    ...Object.fromEntries(
      rows.map((one) => [
        one.name,
        t("packageItem", {
          name: one.name,
          classes: one.classes.length,
          val: one.images.val,
          at: format.dateTime(new Date(one.createdAt), { dateStyle: "short" }),
        }),
      ]),
    ),
  };
  return <Select label={t("package")} value={value} onValueChange={(next) => onChange(String(next ?? ""))} items={items} className="w-full" />;
}
