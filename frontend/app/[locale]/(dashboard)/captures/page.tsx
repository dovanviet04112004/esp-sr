"use client";

import { Banner, Button, Input, LayerDialog, Switch } from "@cloudflare/kumo";
import { CheckSquareIcon, HourglassIcon, PackageIcon, TagIcon, TrashIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Suspense, useEffect, useMemo, useState } from "react";

import { CaptureGrid } from "@/components/captures/capture-grid";
import { CaptureViewer } from "@/components/captures/capture-viewer";
import { DateField } from "@/components/ui/date-field";
import { NO_ACTIVITY, useClassName, useClassesMatching, type CaptureCounts, type CapturePage } from "@/components/captures/shared";
import { useLength } from "@/components/datasets/shared";
import { PickActivity } from "@/components/journal/assign-activity";
import { FilterBar, useSettled } from "@/components/ui/filter-bar";
import { BottomBar } from "@/components/ui/bottom-bar";
import { shownInline, useNotify } from "@/components/ui/notify";
import { PageHeader, PageLayout, useDeskOnly } from "@/components/ui/page";
import { StatePill, type Tone } from "@/components/ui/pill";
import { SkeletonLine } from "@/components/ui/skeleton";
import { Link, useRouter } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { useSession } from "@/lib/auth";
import { useFault } from "@/lib/fault";
import { IMPORT_NAME, importNameOf, todayIso } from "@/lib/format";
import { CAPTURE_KEYS, ENTRY_KEYS, useLinkState, type LinkState } from "@/lib/socket";
import { useUrlLayer, useUrlState } from "@/lib/url-state";

const kPage = 40;
const DEFAULTS = { q: "", deviceId: "", kind: "", label: "", vision: "", quality: "", activity: "", from: "", to: "", open: "" };
const LINK_TONE: Record<LinkState, Tone> = { connecting: "idle", live: "good", down: "waiting" };

function upperFirst(text: string): string {
  return text.charAt(0).toLocaleUpperCase() + text.slice(1);
}

interface NotesCount {
  notes: number;
  seconds: number;
  noText: number;
  asrOnly: number;
  max: number;
}

/** The journal page's filter as Đóng gói ghi chú reads it: no kind or class, since it packs journal notes alone. */
interface NotesFilter {
  search?: string;
  labels?: string;
  deviceId?: string;
  from?: string;
  to?: string;
}

/** Đóng gói ghi chú: the journal notes the page's filter shows become one speech corpus of Nhập kho (KEHOACH 10.9). */
function PackNotes({ filter, board, onClose }: { filter: NotesFilter; board: string | null; onClose: () => void }) {
  const t = useTranslations("captures");
  const imports = useTranslations("imports");
  const common = useTranslations("common");
  const faultOf = useFault();
  const notify = useNotify();
  const router = useRouter();
  const cache = useQueryClient();
  const length = useLength();
  const [from, setFrom] = useState(filter.from ?? "");
  const [to, setTo] = useState(filter.to ?? "");
  const [withAsr, setWithAsr] = useState(false);
  const [name, setName] = useState(() => importNameOf(`ghi chu ${board ?? ""} ${todayIso()}`));
  const [ownSource, setOwnSource] = useState<string | null>(null);
  const range = from || to ? ` ${from || "…"}–${to || "…"}` : "";
  const source = ownSource ?? t("packSource", { board: board ?? t("boardAll"), range });
  const chosen: NotesFilter = { ...filter, from: from || undefined, to: to || undefined };
  const asked = new URLSearchParams(Object.entries(chosen).filter((pair): pair is [string, string] => Boolean(pair[1])));
  if (withAsr) {
    asked.set("withAsr", "true");
  }
  const count = useQuery({
    queryKey: ["imports", "notes", asked.toString()],
    queryFn: () => api<NotesCount>(`/imports/notes/count?${asked.toString()}`),
    placeholderData: keepPreviousData,
  });
  const pack = useMutation({
    mutationFn: () => api<{ id: string; name: string }>("/imports/notes", { method: "POST", json: { ...chosen, withAsr, name, source } }),
    onSuccess: (made) => {
      void cache.invalidateQueries({ queryKey: ["imports"] });
      notify.done(t("packed", { name: made.name }));
      router.push(`/imports?import=${made.id}`);
    },
    onError: shownInline,
  });
  const held = count.data;
  const tooMany = held !== undefined && held.notes > held.max;
  const ready = IMPORT_NAME.test(name) && source.trim() !== "" && held !== undefined && held.notes > 0 && !tooMany;
  return (
    <LayerDialog.Root open onOpenChange={(open) => (open ? null : onClose())} dismissDisabled={pack.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("packTitle")}</LayerDialog.Title>
        <LayerDialog.Description>{t("packLead")}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            <p className="m-0 text-sm">
              <span className="text-kumo-subtle">{t("filterBoard")}: </span>
              <span className="font-medium">{board ?? t("boardAll")}</span>
              {filter.search ? <span className="text-kumo-subtle"> · {t("packSearch", { search: filter.search })}</span> : null}
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <DateField label={t("packFrom")} required={false} value={from} max={to || undefined} onChange={setFrom} />
              <DateField label={t("packTo")} required={false} value={to} min={from || undefined} onChange={setTo} />
            </div>
            <div className="flex flex-col gap-1 rounded-lg bg-kumo-tint px-3 py-2">
              {held === undefined ? (
                <SkeletonLine minWidth={40} maxWidth={70} />
              ) : (
                <>
                  <span className="font-semibold tabular-nums">{t("packCount", { notes: held.notes, length: length(held.seconds) })}</span>
                  {held.noText + (withAsr ? 0 : held.asrOnly) > 0 ? (
                    <span className="text-sm text-kumo-subtle">{t("packLeftOut", { noText: held.noText, asrOnly: withAsr ? 0 : held.asrOnly })}</span>
                  ) : null}
                  {held.notes === 0 ? <span className="text-sm text-kumo-warning">{t("packNone")}</span> : null}
                  {tooMany ? <span className="text-sm text-kumo-warning">{t("packTooMany", { max: held.max })}</span> : null}
                </>
              )}
            </div>
            <Switch label={t("packWithAsr")} checked={withAsr} onCheckedChange={setWithAsr} />
            <Input
              label={imports("name")}
              description={name !== "" && !IMPORT_NAME.test(name) ? imports("nameBad") : imports("nameHint")}
              className="font-mono"
              value={name}
              onChange={(event) => setName(event.target.value.toLowerCase())}
              onBlur={() => setName((typed) => (IMPORT_NAME.test(typed) ? typed : importNameOf(typed)))}
            />
            <Input label={imports("source")} description={t("packSourceHint")} value={source} onChange={(event) => setOwnSource(event.target.value)} />
            {pack.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(pack.error)} /> : null}
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary loading={pack.isPending} disabled={!ready} onClick={() => pack.mutate()}>
            {t("packDo")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}

/** ADMIN's confirmation before captures go for good: how many, and that the board will not send them again (KEHOACH 10.6). */
function DeleteCaptures({ ids, onClose, onDone }: { ids: string[]; onClose: () => void; onDone: () => void }) {
  const t = useTranslations("captures");
  const common = useTranslations("common");
  const notify = useNotify();
  const faultOf = useFault();
  const cache = useQueryClient();
  const remove = useMutation({
    mutationFn: () => api<{ deleted: number }>("/captures/delete", { method: "POST", json: { ids } }),
    onSuccess: (done) => {
      void cache.invalidateQueries({ queryKey: CAPTURE_KEYS.all });
      notify.done(t("deleted", { count: done.deleted }));
      onDone();
    },
    onError: shownInline,
  });
  return (
    <LayerDialog.Alert
      open
      onOpenChange={(open) => {
        if (!open) {
          remove.reset();
          onClose();
        }
      }}
      dismissDisabled={remove.isPending}
    >
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("deleteTitle", { count: ids.length })}</LayerDialog.Title>
        <LayerDialog.Description>{t("deleteWarn")}</LayerDialog.Description>
        <LayerDialog.Body>
          {remove.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(remove.error)} /> : <span />}
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary variant="destructive" loading={remove.isPending} onClick={() => remove.mutate()}>
            {t("deleteButton", { count: ids.length })}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Alert>
  );
}

/** Every capture somebody may see, by day, searched, filtered and paged by the api; one opens over the list and ‹ ›
 *  walks the set; ADMIN marks many and deletes them (KEHOACH 10.12). */
function CapturesList() {
  const t = useTranslations("captures");
  const table = useTranslations("common");
  const devices = useTranslations("devices");
  const journal = useTranslations("journal");
  const cache = useQueryClient();
  const notify = useNotify();
  const { user } = useSession();
  const staff = user?.role !== "USER";
  const admin = user?.role === "ADMIN";
  const link = useLinkState();
  const nameOf = useClassName();
  const matching = useClassesMatching();
  const [url, setUrl] = useUrlState(DEFAULTS);
  const [opened, open, close] = useUrlLayer("open");
  const zoomed = useSearchParams().get("zoom") !== null;
  const [walkedTo, setWalkedTo] = useState("");
  const [typed, setTyped] = useState(url.q);
  const settled = useSettled(typed.trim());
  const [choosing, setChoosing] = useState(false);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [deleting, setDeleting] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const [packing, setPacking] = useState(false);
  const deskOnly = useDeskOnly(t("deleteTitle", { count: chosen.size }), t("deleteDeskOnly"));

  useEffect(() => {
    if (settled !== url.q) {
      setUrl({ q: settled });
    }
  }, [settled, url.q, setUrl]);

  const filter = useMemo(() => {
    const query = new URLSearchParams();
    if (url.q) {
      query.set("search", url.q);
      const labels = matching(url.q);
      if (labels.length > 0) {
        query.set("labels", labels.join(","));
      }
    }
    for (const key of ["deviceId", "label", "vision", "quality", "activity", "from", "to"] as const) {
      if (url[key]) {
        query.set(key, url[key]);
      }
    }
    if (url.kind) {
      query.set("mode", url.kind);
    }
    return query.toString();
  }, [url.q, url.deviceId, url.label, url.vision, url.quality, url.activity, url.from, url.to, url.kind, matching]);

  useEffect(() => {
    setChosen(new Set());
  }, [filter]);

  const captures = useInfiniteQuery({
    queryKey: CAPTURE_KEYS.list(filter),
    initialPageParam: "",
    queryFn: ({ pageParam }) => {
      const query = new URLSearchParams(filter);
      query.set("take", String(kPage));
      if (pageParam) {
        query.set("cursor", pageParam);
      }
      return api<CapturePage>(`/captures?${query.toString()}`);
    },
    getNextPageParam: (last) => last.next ?? undefined,
  });
  const counts = useQuery({
    queryKey: CAPTURE_KEYS.counts(filter),
    queryFn: () => api<CaptureCounts>(`/captures/counts?${filter}`),
    placeholderData: keepPreviousData,
  });

  const rows = captures.data?.pages.flatMap((page) => page.rows) ?? [];
  const first = captures.data?.pages[0];
  const tally = counts.data;
  const filtered = Object.entries(url).some(([key, value]) => key !== "open" && value !== "");
  const boards = Object.fromEntries((tally?.devices ?? []).map((one) => [one.deviceId, one.name ?? one.deviceId]));
  if (url.deviceId && !boards[url.deviceId]) {
    boards[url.deviceId] = url.deviceId;
  }
  const labels = Object.fromEntries(
    Object.keys(tally?.labels ?? {})
      .map((name) => [name, upperFirst(nameOf(name))] as const)
      .sort(([, left], [, right]) => left.localeCompare(right)),
  );
  if (url.label && !labels[url.label]) {
    labels[url.label] = upperFirst(nameOf(url.label));
  }
  const kinds = Object.fromEntries((tally?.activities ?? []).filter((one) => one.key !== NO_ACTIVITY).map((one) => [one.key, one.name ?? one.key]));
  if (url.activity && url.activity !== NO_ACTIVITY && !kinds[url.activity]) {
    kinds[url.activity] = url.activity;
  }
  const versions = Object.fromEntries(Object.keys(tally?.versions ?? {}).sort().map((version) => [version, version] as const));
  if (url.vision && !versions[url.vision]) {
    versions[url.vision] = url.vision;
  }

  // The full-screen picture has a history entry of its own, and ‹ › there rewrite that one: leaving it lands on the viewer's,
  // which still names the capture it was opened with until the one on screen is written there.
  const onScreen = opened && !zoomed && walkedTo ? walkedTo : opened;
  useEffect(() => {
    if (zoomed || !walkedTo) {
      return;
    }
    if (opened && opened !== walkedTo) {
      setUrl({ open: walkedTo });
    } else {
      setWalkedTo("");
    }
  }, [zoomed, walkedTo, opened, setUrl]);
  function walk(id: string): void {
    setUrl({ open: id });
    if (zoomed) {
      setWalkedTo(id);
    }
  }
  // A board's own entry keeps its captures; only the loose ones and those put there by hand move.
  const marked = rows.filter((row) => chosen.has(row.id));
  const free = marked.filter((row) => row.entry?.guided !== true);
  const byHand = marked.filter((row) => row.entry?.guided === false);
  const unassign = useMutation({
    mutationFn: () => api<{ captures: number }>("/journal/unassign", { method: "POST", json: { captureIds: byHand.map((row) => row.id) } }),
    onSuccess: (done) => {
      void cache.invalidateQueries({ queryKey: CAPTURE_KEYS.all });
      void cache.invalidateQueries({ queryKey: ENTRY_KEYS.all });
      notify.done(journal("unassigned", { count: done.captures }));
      setChosen(new Set());
    },
    onError: notify.failed,
  });
  const at = onScreen ? rows.findIndex((row) => row.id === onScreen) : -1;
  const older = (): void => {
    const next = rows[at + 1];
    if (next) {
      walk(next.id);
    } else if (captures.hasNextPage) {
      void captures.fetchNextPage().then((done) => {
        const loaded = done.data?.pages.flatMap((page) => page.rows) ?? [];
        const after = loaded[at + 1];
        if (after) {
          walk(after.id);
        }
      });
    }
  };
  const newer = at > 0 ? () => walk(rows[at - 1]?.id ?? "") : undefined;

  function toggle(id: string): void {
    const next = new Set(chosen);
    if (!next.delete(id)) {
      next.add(id);
    }
    setChosen(next);
  }

  return (
    <>
      <PageHeader
        title={t("title")}
        description={staff ? t("lead") : t("leadUser")}
        meta={<StatePill tone={LINK_TONE[link]}>{devices(`link_${link}`)}</StatePill>}
        actions={
          staff ? (
            <Button variant="secondary" icon={PackageIcon} onClick={() => setPacking(true)}>
              {t("pack")}
            </Button>
          ) : undefined
        }
      />
      {packing ? (
        <PackNotes
          filter={{
            search: url.q || undefined,
            labels: url.q ? matching(url.q).join(",") || undefined : undefined,
            deviceId: url.deviceId || undefined,
            from: url.from || undefined,
            to: url.to || undefined,
          }}
          board={url.deviceId ? (boards[url.deviceId] ?? url.deviceId) : null}
          onClose={() => setPacking(false)}
        />
      ) : null}

      <PageLayout>
        <div className="flex flex-col gap-3">
          <FilterBar
            search={{ value: typed, onChange: setTyped, placeholder: t("searchHint") }}
            range={{ from: url.from, to: url.to, onFrom: (next) => setUrl({ from: next }), onTo: (next) => setUrl({ to: next }) }}
            filters={[
              {
                key: "activity",
                label: t("filterActivity"),
                value: url.activity,
                onChange: (next) => setUrl({ activity: next }),
                items: { "": t("activityAll"), [NO_ACTIVITY]: t("activityNone"), ...kinds },
                counts: tally ? Object.fromEntries(tally.activities.map((one) => [one.key, one.count])) : undefined,
              },
              {
                key: "deviceId",
                label: t("filterBoard"),
                value: url.deviceId,
                onChange: (next) => setUrl({ deviceId: next }),
                items: { "": t("boardAll"), ...boards },
                counts: tally
                  ? { "": tally.devices.reduce((sum, one) => sum + one.count, 0), ...Object.fromEntries(tally.devices.map((one) => [one.deviceId, one.count])) }
                  : undefined,
                searchable: true,
              },
              {
                key: "kind",
                label: t("filterMode"),
                value: url.kind,
                onChange: (next) => setUrl({ kind: next }),
                items: { "": t("modeAll"), PHOTO: t("modePHOTO"), JOURNAL: t("modeJOURNAL") },
                counts: tally ? { "": tally.modes.PHOTO + tally.modes.JOURNAL, ...tally.modes } : undefined,
              },
              {
                key: "label",
                label: t("filterLabel"),
                value: url.label,
                onChange: (next) => setUrl({ label: next }),
                items: { "": t("labelAll"), ...labels },
                counts: tally ? tally.labels : undefined,
                searchable: true,
              },
              {
                key: "vision",
                label: t("filterVision"),
                value: url.vision,
                onChange: (next) => setUrl({ vision: next }),
                items: { "": t("visionAll"), ...versions },
                counts: tally ? tally.versions : undefined,
              },
              {
                key: "quality",
                label: t("filterQuality"),
                value: url.quality,
                onChange: (next) => setUrl({ quality: next }),
                items: { "": t("qualityAll"), SHORT: t("qualitySHORT"), OK: t("qualityOK") },
                counts: tally ? tally.qualities : undefined,
              },
            ]}
          />
          {tally && tally.waiting.length > 0 ? (
            <p className="m-0 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg bg-kumo-tint px-3 py-2 text-sm">
              <HourglassIcon size={16} className="shrink-0 text-kumo-subtle" aria-hidden />
              <span>{t("waitingHint")}</span>
              {tally.waiting.map((one) => (
                <Link key={one.deviceId} href={`/devices/${one.deviceId}`} className="text-kumo-link hover:underline">
                  {`${one.name ?? one.deviceId} (${t("waitingCount", { count: one.count })})`}
                </Link>
              ))}
            </p>
          ) : null}
          <div className="flex min-h-9 flex-wrap items-center justify-between gap-2">
            <span className="text-sm text-kumo-subtle tabular-nums">
              {tally ? t("tally", { captures: tally.total, boxes: tally.boxes }) : <SkeletonLine minWidth={30} maxWidth={50} />}
            </span>
            {rows.length > 0 ? (
              <Button
                variant={choosing ? "primary" : "secondary"}
                size="sm"
                icon={<CheckSquareIcon />}
                onClick={() => {
                  setChoosing(!choosing);
                  setChosen(new Set());
                }}
              >
                {choosing ? t("chooseDone") : t("choose")}
              </Button>
            ) : null}
          </div>
          <CaptureGrid
            rows={captures.data ? rows : undefined}
            pending={captures.isPending}
            failed={captures.isError}
            onRetry={() => void captures.refetch()}
            empty={filtered ? t("noMatch") : t("empty")}
            emptyHint={filtered ? t("noMatchHint") : t("emptyHint")}
            onOpen={open}
            chosen={choosing ? chosen : undefined}
            onToggle={choosing ? toggle : undefined}
            paging={
              first
                ? {
                    shown: rows.length,
                    total: first.total,
                    exact: first.totalIsExact,
                    onMore: captures.hasNextPage ? () => void captures.fetchNextPage() : undefined,
                    loading: captures.isFetchingNextPage,
                  }
                : undefined
            }
          />
        </div>
      </PageLayout>

      {choosing ? (
        <BottomBar pinned className="justify-between">
          <span className="font-medium tabular-nums">{chosen.size > 0 ? table("chosen", { count: chosen.size }) : t("chooseHint")}</span>
          <span className="flex flex-wrap items-center gap-2">
            {rows.length > 0 && chosen.size < rows.length ? (
              <Button variant="ghost" size="sm" onClick={() => setChosen(new Set(rows.map((row) => row.id)))}>
                {t("chooseLoaded", { count: rows.length })}
              </Button>
            ) : null}
            {chosen.size > 0 ? (
              <Button variant="ghost" size="sm" onClick={() => setChosen(new Set())}>
                {table("unchoose")}
              </Button>
            ) : null}
            {admin ? (
              <Button variant="secondary-destructive" size="sm" icon={<TrashIcon />} disabled={chosen.size === 0} onClick={() => deskOnly.run(() => setDeleting(true))}>
                {t("deleteButton", { count: chosen.size })}
              </Button>
            ) : null}
            {byHand.length > 0 ? (
              <Button variant="secondary" size="sm" loading={unassign.isPending} onClick={() => unassign.mutate()}>
                {journal("unassign", { count: byHand.length })}
              </Button>
            ) : null}
            <Button variant="primary" size="sm" icon={<TagIcon />} disabled={free.length === 0} onClick={() => setAssigning(true)}>
              {journal("assign", { count: free.length })}
            </Button>
          </span>
        </BottomBar>
      ) : null}
      {deskOnly.sheet}
      {onScreen ? (
        <CaptureViewer
          id={onScreen}
          row={at >= 0 ? rows[at] : undefined}
          at={at >= 0 ? at + 1 : undefined}
          total={first?.total}
          onPrevious={newer}
          onNext={at >= 0 && (at + 1 < rows.length || captures.hasNextPage) ? older : undefined}
          onClose={close}
        />
      ) : null}
      {assigning ? (
        <PickActivity
          title={journal("assignTitle", { count: free.length })}
          lead={journal("assignLead")}
          action={journal("assign", { count: free.length })}
          seen={[...new Set(free.flatMap((row) => row.boxes.map((box) => box.name)))]}
          send={async (activityId) => {
            const done = await api<{ captures: number }>("/journal/assign", { method: "POST", json: { captureIds: free.map((row) => row.id), activityId } });
            setChosen(new Set());
            setChoosing(false);
            return journal("assigned", { count: done.captures });
          }}
          onClose={() => setAssigning(false)}
        />
      ) : null}
      {deleting ? (
        <DeleteCaptures
          ids={[...chosen]}
          onClose={() => setDeleting(false)}
          onDone={() => {
            setDeleting(false);
            setChosen(new Set());
            setChoosing(false);
          }}
        />
      ) : null}
    </>
  );
}

export default function CapturesPage() {
  return (
    <Suspense>
      <CapturesList />
    </Suspense>
  );
}
