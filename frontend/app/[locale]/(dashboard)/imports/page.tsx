"use client";

import { Banner, Button, Input, LayerCard, LayerDialog, Meter, Select, Tabs } from "@cloudflare/kumo";
import {
  ArrowClockwiseIcon,
  CopyIcon,
  DownloadSimpleIcon,
  FileZipIcon,
  PlusIcon,
  UploadSimpleIcon,
  WarningCircleIcon,
  WarningIcon,
} from "@phosphor-icons/react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import { Suspense, useEffect, useRef, useState, type ReactNode } from "react";

import { JobStatePill, type JobStatus } from "@/components/jobs/progress";
import { DataTable, type Column } from "@/components/tables/data-table";
import { FilterBar, useSettled } from "@/components/ui/filter-bar";
import { shownInline, useNotify } from "@/components/ui/notify";
import { AsideCard, Facts, PageHeader, PageLayout, RecordDialog, type RecordParts } from "@/components/ui/page";
import { StatePill } from "@/components/ui/pill";
import { useOptional } from "@/components/ui/optional";
import { SkeletonLine } from "@/components/ui/skeleton";
import { Link } from "@/i18n/navigation";
import { api, sendFile } from "@/lib/api";
import { useFault } from "@/lib/fault";
import { IMPORT_NAME, importNameOf } from "@/lib/format";
import { checkCorpus, type CheckProblem, type CorpusCheck, type CorpusLayout } from "@/lib/zip-check";
import type { Page } from "@/lib/socket";
import { useUrlState } from "@/lib/url-state";

type Kind = "SPEECH" | "NOISE" | "RIR";
type Way = "UPLOAD" | "SERVER" | "FETCH";
// The api's own rules for a FETCH source (KEHOACH 10.9): a Hub dataset at a 40-hex commit, or an https zip and its sha256.
const HUB_DATASET = /^[A-Za-z0-9][\w.-]{0,95}\/[\w.-]{1,96}$/;
const COMMIT = /^[0-9a-f]{40}$/i;
const SHA256 = /^[0-9a-f]{64}$/i;
type State = "UPLOADING" | "UNQUEUED" | JobStatus;

interface ImportRow {
  id: string;
  name: string;
  kind: Kind;
  source: string;
  fetchFrom: string | null;
  fetchPin: string | null;
  fetchInclude: string | null;
  license: string;
  way: Way;
  state: State;
  sizeBytes: number | null;
  sha256: string | null;
  jobId: string | null;
  clips: number | null;
  kept: number | null;
  reasons: Record<string, number> | null;
  createdBy: string | null;
  createdAt: string;
}

interface ImportDetail extends ImportRow {
  firstRejects: { item: string; seconds: number | null; reason: string }[];
}

interface Counts {
  all: number;
  byKind: Record<Kind, number>;
  byState: Record<string, number>;
}

const KINDS: Kind[] = ["SPEECH", "NOISE", "RIR"];
const STATES: State[] = ["UPLOADING", "UNQUEUED", "QUEUED", "RUNNING", "DONE", "FAILED", "CANCELLED"];
const SHORT_SHA = 12;
const kPage = 50;
const kPercent = 100;
const kRereadMs = 5_000;
const BYTES_PER_MB = 1_048_576;
const DEFAULTS = { q: "", kind: "", state: "", import: "" };
const KEYS = { all: ["imports"] as const, list: (filter: string) => ["imports", "list", filter] as const, counts: ["imports", "counts"] as const };
const GOING: State[] = ["QUEUED", "RUNNING", "CANCELLING", "WAITING"];

function ImportState({ state }: { state: State }) {
  const t = useTranslations("imports");
  if (state === "UPLOADING" || state === "UNQUEUED") {
    return <StatePill tone="waiting">{t(`state_${state}`)}</StatePill>;
  }
  return <JobStatePill status={state} />;
}

// What a zip of each kind holds, and each form a speech corpus may take, as the import layout reads them (KEHOACH 10.9).
const TREE: Record<Kind, string> = {
  SPEECH: "",
  NOISE: "kho.zip\n└── on/\n    ├── quat_tran.wav\n    └── duong_pho.flac",
  RIR: "kho.zip\n└── phong/\n    ├── phong_khach.wav\n    └── phong_ngu.wav",
};
const FORMS: Exclude<CorpusLayout, "FILES">[] = ["TSV", "HF_LISTING", "PARQUET", "PAIRS"];
const FORM_TREE: Record<(typeof FORMS)[number], string> = {
  TSV: "kho.zip\n├── metadata.tsv\n└── clips/\n    ├── mot.wav\n    └── hai.wav",
  HF_LISTING: "kho.zip\n└── train/\n    ├── metadata.csv\n    ├── mot.wav\n    └── hai.wav",
  PARQUET: "kho.zip\n└── data/\n    ├── train-00000-of-00002.parquet\n    └── train-00001-of-00002.parquet",
  PAIRS: "kho.zip\n└── data/\n    ├── mot.wav\n    ├── mot.txt\n    ├── hai.wav\n    └── hai.txt",
};
const FORM_SAMPLE: Partial<Record<(typeof FORMS)[number], string>> = {
  TSV: "file\ttext\tspeaker\nclips/mot.wav\tbật đèn phòng khách\tspk_a\nclips/hai.wav\ttắt quạt\tspk_b\n",
  HF_LISTING: "file_name,transcription,speaker_id\nmot.wav,bật đèn phòng khách,spk_a\nhai.wav,tắt quạt,spk_b\n",
  PAIRS: "mot.txt: bật đèn phòng khách\nhai.txt: tắt quạt\n",
};
const SAMPLE_ZIP: Partial<Record<(typeof FORMS)[number], string>> = { TSV: "tsv", HF_LISTING: "hf", PAIRS: "pairs" };

/** What the chosen import's zip must hold: for speech each form it may take, a tree, words to copy and a sample zip. */
function ZipGuide({ kind }: { kind: Kind }) {
  const t = useTranslations("imports");
  const notify = useNotify();
  const [form, setForm] = useState<(typeof FORMS)[number]>("TSV");
  const sample = FORM_SAMPLE[form];
  const zip = SAMPLE_ZIP[form];
  const fetchSample = useMutation({
    mutationFn: () => api<Blob>(`/imports/samples/${zip}`, { as: "blob" }),
    onSuccess: (blob) => {
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = `mau_${zip}.zip`;
      link.click();
      URL.revokeObjectURL(link.href);
    },
    onError: notify.failed,
  });
  const tree = (text: string) => <pre className="m-0 overflow-x-auto rounded-lg bg-kumo-tint px-3 py-2 font-mono text-xs leading-relaxed">{text}</pre>;
  if (kind !== "SPEECH") {
    return (
      <div className="flex flex-col gap-2">
        <p className="m-0 text-sm text-pretty">{t(`guide_${kind}`)}</p>
        {tree(TREE[kind])}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <p className="m-0 text-sm text-pretty">{t("guide_SPEECH")}</p>
      <Tabs
        variant="segmented"
        value={form}
        onValueChange={(next) => setForm(next as (typeof FORMS)[number])}
        tabs={FORMS.map((one) => ({ value: one, label: t(`form_${one}`) }))}
      />
      <p className="m-0 text-sm text-pretty text-kumo-subtle">{t(`formHint_${form}`)}</p>
      {tree(FORM_TREE[form])}
      {sample ? tree(sample.replaceAll("\t", "  →  ")) : null}
      <div className="flex flex-wrap gap-2">
        {sample ? (
          <Button variant="secondary" size="sm" icon={CopyIcon} onClick={() => void navigator.clipboard.writeText(sample).then(() => notify.done(t("copied")))}>
            {t("copySample")}
          </Button>
        ) : null}
        {zip ? (
          <Button variant="secondary" size="sm" icon={DownloadSimpleIcon} loading={fetchSample.isPending} onClick={() => fetchSample.mutate()}>
            {t("sampleZip")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/** The chosen zip as the browser read it: its form, the first clips or each parquet, what blocks the upload and what only warns. */
function ZipCheck({ check }: { check: CorpusCheck }) {
  const t = useTranslations("imports");
  const said = (one: CheckProblem) => t(`check_${one.code}`, { count: one.count ?? 0, example: one.example ?? "", line: one.line ?? 0 });
  return (
    <div className="flex flex-col gap-2">
      <p className="m-0 text-sm font-medium tabular-nums">{t("checkLine", { layout: t(`layout_${check.layout}`), clips: check.clips, audio: check.audio })}</p>
      {check.parquets.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
          {check.parquets.slice(0, 5).map((one) => (
            <li key={one.name} className="flex flex-col">
              <span className="truncate font-mono text-xs">{one.name}</span>
              <span className="text-kumo-subtle tabular-nums">{t("checkParquet", { rows: one.rows, columns: one.columns.join(", ") })}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {check.sample.length > 0 ? (
        <div className="overflow-x-auto rounded-lg border border-kumo-hairline">
          <table className="w-full text-left text-xs">
            <tbody>
              {check.sample.map((row) => (
                <tr key={`${row.file}-${row.text}`} className="border-b border-kumo-hairline last:border-0">
                  <td className="max-w-40 truncate px-2 py-1 font-mono">{row.file}</td>
                  <td className="px-2 py-1">{row.text}</td>
                  <td className="px-2 py-1 font-mono text-kumo-subtle">{row.speaker}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {check.errors.length > 0 ? (
        <Banner
          variant="error"
          icon={<WarningCircleIcon weight="fill" />}
          title={t("checkErrors")}
          description={
            <ul className="m-0 flex list-disc flex-col gap-1 pl-4">
              {check.errors.map((one) => (
                <li key={`${one.code}-${one.example ?? ""}`}>{said(one)}</li>
              ))}
            </ul>
          }
        />
      ) : (
        <p className="m-0 text-sm text-kumo-success">{t("checkOk")}</p>
      )}
      {check.warnings.length > 0 ? (
        <Banner
          variant="alert"
          icon={<WarningIcon weight="fill" />}
          title={t("checkWarnings")}
          description={
            <ul className="m-0 flex list-disc flex-col gap-1 pl-4">
              {check.warnings.map((one) => (
                <li key={`${one.code}-${one.example ?? ""}`}>{said(one)}</li>
              ))}
            </ul>
          }
        />
      ) : null}
    </div>
  );
}

/** Where a FETCH import comes from, as its record shows it: the source, its pin, the files taken. */
function useFetchFacts(): (one: ImportRow) => [string, ReactNode][] {
  const t = useTranslations("imports");
  return (one) =>
    one.fetchFrom
      ? [
          [t("fetchFrom"), <span key="f" className="font-mono text-sm break-all">{one.fetchFrom}</span>],
          [t("fetchPinShort"), <span key="p" className="font-mono text-sm" title={one.fetchPin ?? ""}>{(one.fetchPin ?? "").slice(0, SHORT_SHA)}</span>],
          ...(one.fetchInclude ? [[t("fetchInclude"), <span key="i" className="font-mono text-sm">{one.fetchInclude}</span>] as [string, ReactNode]] : []),
        ]
      : [];
}

/** The zip of an UPLOAD import, checked in the browser first, then sent with how far it has gone; a refused one is said in
 *  words and another can follow. */
function SendZip({ id, kind, onSent }: { id: string; kind: Kind; onSent: () => void }) {
  const t = useTranslations("imports");
  const format = useFormatter();
  const faultOf = useFault();
  const notify = useNotify();
  const cache = useQueryClient();
  const picker = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [check, setCheck] = useState<CorpusCheck | null>(null);
  const [share, setShare] = useState(0);
  const send = useMutation({
    mutationFn: (zip: File) => sendFile<ImportDetail>(`/imports/${id}/zip`, zip, "application/zip", setShare),
    onSuccess: (held) => {
      void cache.invalidateQueries({ queryKey: KEYS.all });
      notify.done(t("zipTaken", { name: held.name }));
      onSent();
    },
    onError: shownInline,
  });
  return (
    <div className="flex flex-col gap-3">
      <input
        ref={picker}
        type="file"
        accept=".zip,application/zip"
        className="sr-only"
        tabIndex={-1}
        onChange={(event) => {
          const picked = event.target.files?.[0] ?? null;
          setFile(picked);
          setCheck(null);
          send.reset();
          if (picked) {
            void checkCorpus(picked, kind).then(setCheck);
          }
        }}
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="secondary" icon={FileZipIcon} disabled={send.isPending} onClick={() => picker.current?.click()}>
          {file ? t("zipOther") : t("zipPick")}
        </Button>
        {file ? (
          <span className="min-w-0 truncate text-sm text-kumo-subtle">
            {file.name} · {format.number(file.size / BYTES_PER_MB, { maximumFractionDigits: 1 })} MB
          </span>
        ) : null}
        {file ? (
          <Button
            variant="primary"
            icon={UploadSimpleIcon}
            loading={send.isPending}
            disabled={check === null || check.errors.length > 0}
            onClick={() => send.mutate(file)}
          >
            {t("zipSend")}
          </Button>
        ) : null}
      </div>
      {!file ? <ZipGuide kind={kind} /> : check === null ? <SkeletonLine minWidth={40} maxWidth={70} /> : <ZipCheck check={check} />}
      {send.isPending ? <Meter label={t("zipSending")} value={Math.round(share * kPercent)} /> : null}
      {send.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(send.error)} /> : null}
    </div>
  );
}

/** Record an import: name, kind, source and licence, and how it arrives; an upload's zip follows in the same dialog. */
function NewImport({ onClose, onMade }: { onClose: () => void; onMade: (id: string) => void }) {
  const t = useTranslations("imports");
  const common = useTranslations("common");
  const optional = useOptional();
  const faultOf = useFault();
  const notify = useNotify();
  const cache = useQueryClient();
  const [name, setName] = useState("");
  const [kind, setKind] = useState<Kind>("NOISE");
  const [source, setSource] = useState("");
  const [license, setLicense] = useState("");
  const [way, setWay] = useState<Way>("UPLOAD");
  const [from, setFrom] = useState("");
  const [pin, setPin] = useState("");
  const [include, setInclude] = useState("");
  const named = IMPORT_NAME.test(name);
  const hub = HUB_DATASET.test(from.trim());
  const zipUrl = /^https:\/\/\S+$/.test(from.trim());
  const pinned = hub ? COMMIT.test(pin.trim()) : SHA256.test(pin.trim());
  const fetchReady = way !== "FETCH" || ((hub || zipUrl) && pinned);
  const fetched =
    way === "FETCH" ? { fetchFrom: from.trim(), fetchPin: pin.trim(), ...(hub && include.trim() ? { fetchInclude: include.trim() } : {}) } : {};
  const make = useMutation({
    mutationFn: () => api<ImportDetail>("/imports", { method: "POST", json: { name, kind, source, license, way, ...fetched } }),
    onSuccess: (made) => {
      void cache.invalidateQueries({ queryKey: KEYS.all });
      notify.done(t("created", { name: made.name }));
      onMade(made.id);
      onClose();
    },
    onError: shownInline,
  });
  return (
    <LayerDialog.Root open onOpenChange={(open) => (open ? null : onClose())} dismissDisabled={make.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("newTitle")}</LayerDialog.Title>
        <LayerDialog.Description>{t("newLead")}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            <Input
              label={t("name")}
              description={name !== "" && !named ? t("nameBad") : t("nameHint")}
              className="font-mono"
              value={name}
              onChange={(event) => setName(event.target.value.toLowerCase())}
              onBlur={() => setName((held) => (IMPORT_NAME.test(held) ? held : importNameOf(held)))}
            />
            <Select
              label={t("kind")}
              value={kind}
              onValueChange={(next) => setKind((next as Kind | null) ?? "NOISE")}
              items={Object.fromEntries(KINDS.map((one) => [one, t(`kind_${one}`)]))}
              className="w-full"
            />
            <Input label={t("source")} description={t("sourceHint")} value={source} onChange={(event) => setSource(event.target.value)} />
            <Input label={t("license")} description={t("licenseHint")} value={license} onChange={(event) => setLicense(event.target.value)} />
            <Select
              label={t("way")}
              value={way}
              onValueChange={(next) => setWay((next as Way | null) ?? "UPLOAD")}
              items={{ UPLOAD: t("way_UPLOAD"), SERVER: t("way_SERVER"), FETCH: t("way_FETCH") }}
              className="w-full"
            />
            <p className="m-0 text-sm text-pretty text-kumo-subtle">{t(`wayHint_${way}`, { name: name || "…" })}</p>
            {way === "FETCH" ? (
              <>
                <Input
                  label={t("fetchFrom")}
                  description={from.trim() !== "" && !hub && !zipUrl ? t("fetchFromBad") : t("fetchFromHint")}
                  className="font-mono"
                  placeholder="chu/ten_bo"
                  value={from}
                  onChange={(event) => setFrom(event.target.value)}
                />
                <Input
                  label={zipUrl ? t("fetchPinZip") : t("fetchPinHub")}
                  description={t(`fetchPin${zipUrl ? "Zip" : "Hub"}${pin.trim() !== "" && !pinned ? "Bad" : "Hint"}`)}
                  className="font-mono"
                  value={pin}
                  onChange={(event) => setPin(event.target.value)}
                />
                {zipUrl ? null : (
                  <Input
                    label={optional(t("fetchInclude"))}
                    description={t("fetchIncludeHint")}
                    className="font-mono"
                    placeholder="data/train-*"
                    value={include}
                    onChange={(event) => setInclude(event.target.value)}
                  />
                )}
              </>
            ) : null}
            {make.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(make.error)} /> : null}
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary
            loading={make.isPending}
            disabled={!named || source.trim() === "" || license.trim() === "" || !fetchReady}
            onClick={() => make.mutate()}
          >
            {t("make")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}

/** One import over the list: where it came from, its zip and job, and once screened, what stays and why the rest went. */
function ImportRecord({ id, children }: { id: string; children: (parts: RecordParts) => ReactNode }) {
  const t = useTranslations("imports");
  const common = useTranslations("common");
  const fetchFacts = useFetchFacts();
  const format = useFormatter();
  const notify = useNotify();
  const cache = useQueryClient();
  const held = useQuery({
    queryKey: [...KEYS.all, "one", id],
    queryFn: () => api<ImportDetail>(`/imports/${id}`),
    refetchInterval: (query) => (query.state.data && GOING.includes(query.state.data.state) ? kRereadMs : false),
  });
  const again = useMutation({
    mutationFn: () => api<ImportDetail>(`/imports/${id}/screen`, { method: "POST" }),
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: KEYS.all });
      notify.done(t("queuedAgain"));
    },
    onError: notify.failed,
  });
  const one = held.data;
  if (held.isError) {
    return children({ title: t("title"), onRetry: () => void held.refetch(), error: held.error, body: null });
  }
  const folder = one ? `import/${one.name}/` : "";
  const rejected = one?.clips != null && one.kept != null ? one.clips - one.kept : null;
  return children({
    title: one?.name ?? t("title"),
    description: one ? t(`kind_${one.kind}`) : undefined,
    meta: one ? <ImportState state={one.state} /> : undefined,
    actions:
      one && (one.state === "UNQUEUED" || one.state === "FAILED" || one.state === "CANCELLED") ? (
        <Button variant="secondary" icon={ArrowClockwiseIcon} loading={again.isPending} onClick={() => again.mutate()}>
          {t("screenAgain")}
        </Button>
      ) : undefined,
    body: (
      <PageLayout
        aside={
          <AsideCard title={t("factsTitle")}>
            {one ? (
              <Facts
                rows={[
                  [t("source"), <span key="s" className="break-all">{one.source}</span>],
                  [t("license"), one.license],
                  [t("way"), t(`way_${one.way}`)],
                  ...fetchFacts(one),
                  [t("size"), one.sizeBytes === null ? common("empty") : `${format.number(one.sizeBytes / BYTES_PER_MB, { maximumFractionDigits: 1 })} MB`],
                  [t("sha256"), one.sha256 ? <span key="h" className="font-mono text-sm" title={one.sha256}>{one.sha256.slice(0, SHORT_SHA)}</span> : common("empty")],
                  [
                    t("job"),
                    one.jobId ? (
                      <Link key="j" href={`/jobs?job=${one.jobId}`} className="text-kumo-link hover:underline">
                        {t("jobOpen")}
                      </Link>
                    ) : (
                      common("empty")
                    ),
                  ],
                  [t("made"), `${format.dateTime(new Date(one.createdAt), { dateStyle: "short", timeStyle: "short" })}${one.createdBy ? ` · ${one.createdBy}` : ""}`],
                ]}
              />
            ) : (
              <SkeletonLine minWidth={40} maxWidth={80} />
            )}
          </AsideCard>
        }
      >
        <div className="flex flex-col gap-4">
          {one?.state === "UPLOADING" ? (
            <LayerCard>
              <LayerCard.Secondary>{t("zipTitle")}</LayerCard.Secondary>
              <LayerCard.Primary>
                <SendZip id={one.id} kind={one.kind} onSent={() => void held.refetch()} />
              </LayerCard.Primary>
            </LayerCard>
          ) : null}
          <LayerCard>
            <LayerCard.Secondary>{t("screenTitle")}</LayerCard.Secondary>
            <LayerCard.Primary className="flex flex-col gap-3">
              {!one ? (
                <SkeletonLine minWidth={40} maxWidth={80} />
              ) : one.clips === null ? (
                <p className="m-0 text-sm text-pretty text-kumo-subtle">{t(`screenNone_${GOING.includes(one.state) ? "going" : one.state === "UPLOADING" ? "zip" : "idle"}`)}</p>
              ) : (
                <>
                  <p className="m-0 font-medium tabular-nums">{t("screenLine", { clips: one.clips, kept: one.kept ?? 0, rejected: rejected ?? 0 })}</p>
                  {one.reasons && Object.keys(one.reasons).length > 0 ? (
                    <Facts rows={Object.entries(one.reasons).map(([reason, count]) => [t.has(`reason_${reason}` as never) ? t(`reason_${reason}` as never) : reason, count])} />
                  ) : null}
                </>
              )}
            </LayerCard.Primary>
          </LayerCard>
          {one && one.firstRejects.length > 0 ? (
            <LayerCard>
              <LayerCard.Secondary>{t("rejectsTitle", { count: one.firstRejects.length })}</LayerCard.Secondary>
              <LayerCard.Primary className="p-0">
                <ul className="m-0 flex list-none flex-col p-0">
                  {one.firstRejects.map((reject) => (
                    <li key={reject.item} className="flex items-baseline justify-between gap-3 border-b border-kumo-hairline px-4 py-2 last:border-0">
                      <span className="min-w-0 truncate font-mono text-sm" title={reject.item}>
                        {reject.item.startsWith(folder) ? reject.item.slice(folder.length) : reject.item}
                      </span>
                      <span className="shrink-0 text-sm text-kumo-subtle">
                        {t.has(`reason_${reject.reason}` as never) ? t(`reason_${reject.reason}` as never) : reject.reason}
                        {reject.seconds === null ? "" : ` · ${format.number(reject.seconds, { maximumFractionDigits: 1 })} s`}
                      </span>
                    </li>
                  ))}
                </ul>
              </LayerCard.Primary>
            </LayerCard>
          ) : null}
        </div>
      </PageLayout>
    ),
  });
}

function Imports() {
  const t = useTranslations("imports");
  const jobs = useTranslations("jobs");
  const format = useFormatter();
  const [url, setUrl] = useUrlState(DEFAULTS);
  const [typed, setTyped] = useState(url.q);
  const settled = useSettled(typed.trim());
  const [making, setMaking] = useState(false);

  useEffect(() => {
    if (settled !== url.q) {
      setUrl({ q: settled });
    }
  }, [settled, url.q, setUrl]);

  const key = new URLSearchParams(Object.entries({ search: url.q, kind: url.kind, state: url.state }).filter(([, value]) => value !== "")).toString();
  const imports = useInfiniteQuery({
    queryKey: KEYS.list(key),
    initialPageParam: 0,
    queryFn: ({ pageParam }) => {
      const query = new URLSearchParams(key);
      query.set("skip", String(pageParam));
      query.set("take", String(kPage));
      return api<Page<ImportRow>>(`/imports?${query.toString()}`);
    },
    getNextPageParam: (last, pages) => {
      const shown = pages.reduce((sum, one) => sum + one.rows.length, 0);
      return shown < last.total ? shown : undefined;
    },
    refetchInterval: (query) => (query.state.data?.pages.some((page) => page.rows.some((row) => GOING.includes(row.state))) ? kRereadMs : false),
  });
  const counts = useQuery({ queryKey: KEYS.counts, queryFn: () => api<Counts>("/imports/counts") });
  const rows = imports.data?.pages.flatMap((page) => page.rows);
  const first = imports.data?.pages[0];
  const tally = counts.data;

  const columns: Column<ImportRow>[] = [
    {
      id: "name",
      header: t("name"),
      priority: 1,
      card: (row) => row.name,
      cell: (row) => (
        <span className="flex min-w-0 flex-col">
          <span className="truncate font-mono font-medium">{row.name}</span>
          <span className="truncate text-sm text-kumo-subtle">{row.source}</span>
        </span>
      ),
    },
    { id: "kind", header: t("kind"), priority: 2, cell: (row) => t(`kind_${row.kind}`) },
    { id: "state", header: t("state"), priority: 1, cell: (row) => <ImportState state={row.state} /> },
    {
      id: "kept",
      header: t("kept"),
      priority: 2,
      numeric: true,
      cell: (row) => (row.clips === null ? <span className="text-kumo-subtle">—</span> : <span className="tabular-nums">{t("keptOf", { kept: row.kept ?? 0, clips: row.clips })}</span>),
    },
    { id: "made", header: t("made"), priority: 3, cell: (row) => <span className="whitespace-nowrap">{format.dateTime(new Date(row.createdAt), { dateStyle: "short" })}</span> },
  ];

  return (
    <>
      <PageHeader
        title={t("title")}
        description={t("lead")}
        actions={
          <Button variant="primary" icon={PlusIcon} onClick={() => setMaking(true)}>
            {t("new")}
          </Button>
        }
      />
      <FilterBar
        search={{ value: typed, onChange: setTyped, placeholder: t("searchHint") }}
        filters={[
          {
            key: "kind",
            label: t("kind"),
            value: url.kind,
            onChange: (next) => setUrl({ kind: next }),
            items: { "": t("kindAll"), ...Object.fromEntries(KINDS.map((one) => [one, t(`kind_${one}`)])) },
            counts: tally ? { "": tally.all, ...tally.byKind } : undefined,
          },
          {
            key: "state",
            label: t("state"),
            value: url.state,
            onChange: (next) => setUrl({ state: next }),
            items: { "": t("stateAll"), ...Object.fromEntries(STATES.map((one) => [one, one === "UPLOADING" || one === "UNQUEUED" ? t(`state_${one}`) : jobs(`status_${one}`)])) },
            counts: tally ? { "": tally.all, ...tally.byState } : undefined,
          },
        ]}
      />
      <DataTable
        id="imports"
        columns={columns}
        rows={rows}
        keyOf={(row) => row.id}
        pending={imports.isPending}
        failed={imports.isError}
        onRetry={() => void imports.refetch()}
        empty={key ? t("noMatch") : t("empty")}
        emptyHint={key ? t("noMatchHint") : t("emptyHint")}
        cardLead="name"
        cardTrailing="state"
        onRowClick={(row) => setUrl({ import: row.id })}
        paging={
          first
            ? {
                shown: rows?.length ?? 0,
                total: first.total,
                onMore: imports.hasNextPage ? () => void imports.fetchNextPage() : undefined,
                loading: imports.isFetchingNextPage,
              }
            : undefined
        }
      />
      {making ? <NewImport onClose={() => setMaking(false)} onMade={(id) => setUrl({ import: id })} /> : null}
      {url.import ? (
        <ImportRecord id={url.import}>{(parts) => <RecordDialog parts={parts} onClose={() => setUrl({ import: "" })} />}</ImportRecord>
      ) : null}
    </>
  );
}

/** Corpora downloaded elsewhere, each with its source and licence, screened by a worker before any split may name it
 *  (KEHOACH 10.9, 10.12). */
export default function ImportsPage() {
  return (
    <Suspense>
      <Imports />
    </Suspense>
  );
}
