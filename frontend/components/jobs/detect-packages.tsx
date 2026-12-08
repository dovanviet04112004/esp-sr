"use client";

import { Banner, Button, Input, LayerDialog, Meter, Select } from "@cloudflare/kumo";
import { CopyIcon, FileZipIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import { useMemo, useRef, useState } from "react";

import { LABEL_KEYS, type DetectLabel } from "@/components/captures/shared";
import { SkeletonLine } from "@/components/ui/skeleton";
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

interface PackageLabel {
  name: string;
  label: string | null;
  source: DetectLabel["source"] | null;
}

export const PACKAGE_KEYS = { all: ["packages"] as const, labels: (id: string) => ["packages", id, "labels"] as const };
// A package as Ultralytics lays a YOLO dataset out, and data.yaml with the Vietnamese labels the web shows (KEHOACH 10.9).
const kTree = [
  "goi.zip",
  "├── model.pt",
  "└── data/",
  "    ├── data.yaml",
  "    ├── images/",
  "    │   ├── train/   a.jpg  b.jpg  …",
  "    │   ├── val/     c.jpg  …",
  "    │   └── test/    …",
  "    └── labels/",
  "        ├── train/   a.txt  b.txt  …",
  "        ├── val/     c.txt  …",
  "        └── test/    …",
].join("\n");
const kLabelLine = "1 0.512 0.430 0.210 0.188";
const kYaml = [
  "path: .",
  "train: images/train",
  "val: images/val",
  "test: images/test",
  "names:",
  "  0: person",
  "  1: buffalo",
  "names_vi:",
  "  0: người",
  "  1: trâu",
  "",
].join("\n");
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

function Code({ text }: { text: string }) {
  return <pre className="m-0 overflow-x-auto rounded-lg bg-kumo-tint px-3 py-2 font-mono text-xs leading-relaxed">{text}</pre>;
}

/** What a package's zip holds, the form Ultralytics writes for YOLO26n, with a data.yaml to copy. */
function PackageGuide() {
  const t = useTranslations("training");
  const notify = useNotify();
  return (
    <div className="flex flex-col gap-2">
      <p className="m-0 text-sm text-pretty">{t("packageGuide")}</p>
      <Code text={kTree} />
      <p className="m-0 text-sm text-pretty text-kumo-subtle">{t("packageGuideLabel")}</p>
      <Code text={kLabelLine} />
      <p className="m-0 text-sm text-pretty text-kumo-subtle">{t("packageGuideYaml")}</p>
      <Code text={kYaml} />
      <Button
        variant="secondary"
        size="sm"
        icon={CopyIcon}
        className="self-start"
        onClick={() => void navigator.clipboard.writeText(kYaml).then(() => notify.done(t("yamlCopied")), notify.failed)}
      >
        {t("copyYaml")}
      </Button>
    </div>
  );
}

/** The Vietnamese label of each class of one package, classes without one first; a blank one shows the class's name. */
export function PackageLabels({ pack, onClose }: { pack: Pick<DetectPackage, "id" | "name">; onClose: () => void }) {
  const t = useTranslations("training");
  const common = useTranslations("common");
  const notify = useNotify();
  const faultOf = useFault();
  const cache = useQueryClient();
  const held = useQuery({ queryKey: PACKAGE_KEYS.labels(pack.id), queryFn: () => api<{ rows: PackageLabel[] }>(`/packages/${pack.id}/labels`) });
  // Only what the person typed; a row nobody touched shows and keeps its label.
  const [typed, setTyped] = useState<Record<string, string>>({});
  const shown = (one: PackageLabel) => typed[one.name] ?? one.label ?? "";
  // Read once from the answer, so a row does not jump while its label is typed.
  const rows = useMemo(() => [...(held.data?.rows ?? [])].sort((a, b) => Number(a.label !== null) - Number(b.label !== null)), [held.data]);
  const missing = rows.filter((one) => one.label === null).length;
  const save = useMutation({
    mutationFn: () => {
      const changed = rows.filter((one) => shown(one).trim() !== (one.label ?? "")).map((one) => ({ name: one.name, label: shown(one) }));
      return api<{ rows: PackageLabel[] }>(`/packages/${pack.id}/labels`, { method: "PUT", json: { labels: changed } });
    },
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: LABEL_KEYS.all });
      void cache.invalidateQueries({ queryKey: PACKAGE_KEYS.labels(pack.id) });
      notify.done(t("labelsSaved", { name: pack.name }));
      onClose();
    },
    onError: shownInline,
  });
  return (
    <LayerDialog.Root open onOpenChange={(open) => (open ? null : onClose())} dismissDisabled={save.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("labelsTitle", { name: pack.name })}</LayerDialog.Title>
        <LayerDialog.Description>{t("labelsLead")}</LayerDialog.Description>
        <LayerDialog.Body>
          {held.isPending ? (
            <div className="flex flex-col gap-3">
              <SkeletonLine minWidth={50} maxWidth={90} />
              <SkeletonLine minWidth={50} maxWidth={90} />
              <SkeletonLine minWidth={50} maxWidth={90} />
            </div>
          ) : held.isError ? (
            <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(held.error)} />
          ) : (
            <div className="flex flex-col gap-3">
              <p className="m-0 text-sm text-kumo-subtle">{t("labelsMissing", { count: missing })}</p>
              <ul className="m-0 flex max-h-[55vh] list-none flex-col gap-2 overflow-y-auto px-0.5 py-1">
                {rows.map((one) => (
                  <li key={one.name} className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-center gap-3">
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate font-mono text-sm">{one.name}</span>
                      {one.source ? <span className="text-xs text-kumo-subtle">{t(`labelSource_${one.source}`)}</span> : null}
                    </span>
                    <Input
                      aria-label={one.name}
                      value={shown(one)}
                      disabled={save.isPending}
                      onChange={(event) => setTyped((now) => ({ ...now, [one.name]: event.target.value }))}
                    />
                  </li>
                ))}
              </ul>
              {save.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(save.error)} /> : null}
            </div>
          )}
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary loading={save.isPending} disabled={!held.data} onClick={() => save.mutate()}>
            {t("labelsSave")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}

/** Upload one package as a zip with model.pt and data/ at its root, the share sent shown as it goes, then label its
 *  classes in Vietnamese (KEHOACH 10.9). */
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
  const [made, setMade] = useState<DetectPackage | null>(null);
  const named = PACKAGE_NAME.test(name);
  const send = useMutation({
    mutationFn: (zip: File) => sendFile<DetectPackage>(`/packages?name=${encodeURIComponent(name)}`, zip, "application/zip", setShare),
    onSuccess: (sent) => {
      void cache.invalidateQueries({ queryKey: PACKAGE_KEYS.all });
      void cache.invalidateQueries({ queryKey: LABEL_KEYS.all });
      notify.done(t("packageUploaded", { name: sent.name, classes: sent.classes.length }));
      onDone(sent.name);
      setMade(sent);
    },
    onError: shownInline,
  });
  if (made) {
    return <PackageLabels pack={made} onClose={onClose} />;
  }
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
            {file ? null : <PackageGuide />}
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
