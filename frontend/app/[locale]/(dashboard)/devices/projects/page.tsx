"use client";

import { Banner, Input, LayerDialog, Select, Textarea } from "@cloudflare/kumo";
import { ArrowSquareOutIcon, PaperPlaneTiltIcon, PencilSimpleIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { Suspense, useEffect, useState } from "react";

import { useCommandSets } from "@/components/commands/send-set";
import { ChipLabel, useProjects, type Project } from "@/components/devices/shared";
import { DataTable, type Column, type RowAction } from "@/components/tables/data-table";
import { FilterBar, useSettled } from "@/components/ui/filter-bar";
import { shownInline, useNotify } from "@/components/ui/notify";
import { useOptional } from "@/components/ui/optional";
import { PageHeader, PageLayout } from "@/components/ui/page";
import { useRouter } from "@/i18n/navigation";
import { api, ApiError } from "@/lib/api";
import { useFault } from "@/lib/fault";
import { fold } from "@/lib/format";
import { DEVICE_KEYS, PROJECT_KEYS } from "@/lib/socket";
import { useUrlState } from "@/lib/url-state";

// The columns of the api's UpdateProjectDto.
const kNameMax = 64;
const kNoteMax = 500;
const kVolumeMax = 100;
// The offline boards a toast names before it counts the rest.
const kNamedOffline = 5;

interface Applied {
  commands: string[];
  volume: string[];
  offline: string[];
}

interface Draft {
  held: Project;
  name: string;
  description: string;
  commandSetId: string;
  volume: string;
}

// Only taken-in boards get the defaults again; waiting ones get them when they are taken in (KEHOACH 10.6).
function takenIn(project: Project): number {
  return project.boards - project.pending;
}

function hasDefaults(project: Project): boolean {
  return project.commandSet !== null || project.volumePercent !== null;
}

/** Every product line, with its boards' standing and the defaults a board gets as it is taken in (KEHOACH 10.6, 10.12). */
function Projects() {
  const t = useTranslations("projects");
  const devices = useTranslations("devices");
  const router = useRouter();
  const [url, setUrl] = useUrlState({ q: "" });
  const [typed, setTyped] = useState(url.q);
  const settled = useSettled(typed.trim());
  const [draft, setDraft] = useState<Draft | null>(null);
  const [applying, setApplying] = useState<Project | null>(null);
  const projects = useProjects();

  useEffect(() => {
    if (settled !== url.q) {
      setUrl({ q: settled });
    }
  }, [settled, url.q, setUrl]);

  const needle = fold(url.q);
  const shown = projects.data?.filter((one) => needle === "" || fold(`${one.name} ${one.key} ${one.description ?? ""}`).includes(needle));
  const defaultsOf = (one: Project) =>
    [one.commandSet ? t("defaultSet", { name: one.commandSet.name }) : null, one.volumePercent === null ? null : t("defaultVolume", { value: one.volumePercent })]
      .filter(Boolean)
      .join(" · ") || t("defaultsNone");
  const open = (one: Project) =>
    setDraft({
      held: one,
      name: one.name,
      description: one.description ?? "",
      commandSetId: one.commandSet?.id ?? "",
      volume: one.volumePercent === null ? "" : String(one.volumePercent),
    });

  const columns: Column<Project>[] = [
    {
      id: "project",
      header: t("colProject"),
      priority: 1,
      card: (row) => row.name,
      cell: (row) => (
        <span className="flex min-w-0 flex-col">
          <span className="truncate font-medium">{row.name}</span>
          <span className="truncate font-mono text-sm text-kumo-subtle">{row.key}</span>
        </span>
      ),
    },
    {
      id: "kind",
      header: t("colKind"),
      priority: 2,
      cell: (row) => (
        <span className="whitespace-nowrap">
          <ChipLabel chip={row.chip} board={row.board} />
        </span>
      ),
    },
    { id: "boards", header: t("colBoards"), priority: 1, numeric: true, cell: (row) => row.boards },
    { id: "online", header: t("colOnline"), priority: 2, numeric: true, cell: (row) => row.online },
    {
      id: "pending",
      header: t("colPending"),
      priority: 2,
      numeric: true,
      cell: (row) => <span className={row.pending > 0 ? "font-medium text-kumo-warning" : undefined}>{row.pending}</span>,
    },
    { id: "update", header: t("colUpdate"), priority: 3, numeric: true, cell: (row) => row.update },
    { id: "defaults", header: t("colDefaults"), priority: 1, truncate: true, card: defaultsOf, cell: defaultsOf },
  ];

  const actionsOf = (row: Project): RowAction[] => [
    { key: "edit", label: t("edit"), icon: PencilSimpleIcon, onSelect: () => open(row) },
    {
      key: "apply",
      label: t("apply"),
      icon: PaperPlaneTiltIcon,
      disabled: !hasDefaults(row) || takenIn(row) === 0,
      onSelect: () => setApplying(row),
    },
    { key: "boards", label: t("seeBoards"), icon: ArrowSquareOutIcon, onSelect: () => router.push(`/devices?project=${row.id}`) },
  ];

  return (
    <>
      <PageHeader title={t("title")} description={t("lead")} />
      <PageLayout>
        <FilterBar search={{ value: typed, onChange: setTyped, placeholder: t("searchHint") }} />
        <DataTable
          id="projects"
          columns={columns}
          rows={shown}
          keyOf={(row) => row.id}
          pending={projects.isPending}
          failed={projects.isError}
          onRetry={() => void projects.refetch()}
          empty={url.q ? devices("noMatch") : t("empty")}
          emptyHint={url.q ? devices("noMatchHint") : t("emptyHint")}
          cardLead="project"
          cardTrailing="boards"
          onRowClick={open}
          rowActions={actionsOf}
          paging={shown ? { shown: shown.length, total: shown.length } : undefined}
        />
      </PageLayout>
      {draft ? <EditProject draft={draft} onChange={setDraft} onClose={() => setDraft(null)} /> : null}
      {applying ? <ApplyProject project={applying} onClose={() => setApplying(null)} /> : null}
    </>
  );
}

/** Name a project and set its defaults; kind and chip are the first board's report, shown and never typed. */
function EditProject({ draft, onChange, onClose }: { draft: Draft; onChange: (next: Draft) => void; onClose: () => void }) {
  const t = useTranslations("projects");
  const common = useTranslations("common");
  const optional = useOptional();
  const cache = useQueryClient();
  const notify = useNotify();
  const faultOf = useFault();
  const sets = useCommandSets();
  const [tried, setTried] = useState(false);
  const volume = draft.volume.trim() === "" ? null : Number(draft.volume);
  const volumeBad = volume !== null && (!Number.isInteger(volume) || volume < 0 || volume > kVolumeMax);
  const nameMissing = tried && draft.name.trim() === "";
  const save = useMutation({
    mutationFn: () =>
      api<Project>(`/projects/${draft.held.id}`, {
        method: "PATCH",
        json: {
          name: draft.name.trim(),
          description: draft.description.trim() || null,
          commandSetId: draft.commandSetId || null,
          volumePercent: volume,
        },
      }),
    onSuccess: (saved) => {
      void cache.invalidateQueries({ queryKey: PROJECT_KEYS.all });
      void cache.invalidateQueries({ queryKey: DEVICE_KEYS.counts });
      void cache.invalidateQueries({ queryKey: DEVICE_KEYS.lists });
      notify.done(t("saved", { name: saved.name }), hasDefaults(saved) && takenIn(saved) > 0 ? t("savedHint") : undefined);
      onClose();
    },
    onError: shownInline,
  });
  const refused = save.error instanceof ApiError && save.error.code === "VALIDATION_FAILED" ? save.error.fields : [];
  const submit = () => {
    setTried(true);
    if (draft.name.trim() !== "" && !volumeBad) {
      save.mutate();
    }
  };
  const setItems = {
    "": t("commandSetNone"),
    ...(draft.held.commandSet ? { [draft.held.commandSet.id]: draft.held.commandSet.name } : {}),
    ...Object.fromEntries((sets.data?.rows ?? []).map((one) => [one.id, one.name])),
  };
  return (
    <LayerDialog.Root open onOpenChange={(next) => !next && onClose()} dismissDisabled={save.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("editTitle", { key: draft.held.key })}</LayerDialog.Title>
        <LayerDialog.Description>{t("editLead")}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            <p className="m-0 text-sm text-kumo-subtle">
              {t("kindLine")} <ChipLabel chip={draft.held.chip} board={draft.held.board} />
            </p>
            <Input
              label={t("name")}
              required
              maxLength={kNameMax}
              value={draft.name}
              error={nameMissing ? t("nameMissing") : refused.includes("name") ? t("nameBad") : undefined}
              onChange={(event) => onChange({ ...draft, name: event.target.value })}
            />
            <Textarea
              label={optional(t("description"))}
              maxLength={kNoteMax}
              rows={2}
              value={draft.description}
              onChange={(event) => onChange({ ...draft, description: event.target.value })}
            />
            <Select
              label={t("commandSet")}
              description={t("commandSetHint")}
              value={draft.commandSetId}
              onValueChange={(next) => onChange({ ...draft, commandSetId: String(next ?? "") })}
              items={setItems}
              className="w-full"
            />
            <Input
              label={optional(t("volume"))}
              description={t("volumeHint")}
              type="number"
              inputMode="numeric"
              min={0}
              max={kVolumeMax}
              step={1}
              value={draft.volume}
              error={tried && volumeBad ? t("volumeBad") : undefined}
              onChange={(event) => onChange({ ...draft, volume: event.target.value })}
            />
            {save.isError && refused.length === 0 ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(save.error)} /> : null}
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary loading={save.isPending} onClick={submit}>
            {t("save")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}

/** Send the defaults again to every taken-in board, after a question that names how many; the toast names the offline
 *  boards the volume could not reach, as down/cmd is not kept for them (KEHOACH 10.6). */
function ApplyProject({ project, onClose }: { project: Project; onClose: () => void }) {
  const t = useTranslations("projects");
  const common = useTranslations("common");
  const notify = useNotify();
  const faultOf = useFault();
  const count = takenIn(project);
  const apply = useMutation({
    mutationFn: () => api<Applied>(`/projects/${project.id}/apply`, { method: "POST" }),
    onSuccess: (done) => {
      const reached = new Set([...done.commands, ...done.volume, ...done.offline]).size;
      const named = done.offline.slice(0, kNamedOffline).join(", ");
      const more = done.offline.length - kNamedOffline;
      notify.done(
        t("applied", { count: reached }),
        done.offline.length > 0 ? t("appliedOffline", { count: done.offline.length, names: named, more: Math.max(0, more) }) : undefined,
      );
      onClose();
    },
    onError: shownInline,
  });
  const what = [
    project.commandSet ? t("applySet", { name: project.commandSet.name }) : null,
    project.volumePercent === null ? null : t("applyVolume", { value: project.volumePercent }),
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <LayerDialog.Root open onOpenChange={(next) => !next && onClose()} dismissDisabled={apply.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("applyTitle", { count, name: project.name })}</LayerDialog.Title>
        <LayerDialog.Description>{what}</LayerDialog.Description>
        <LayerDialog.Body>
          {apply.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(apply.error)} /> : <span />}
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary loading={apply.isPending} onClick={() => apply.mutate()}>
            {t("applySubmit", { count })}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}

export default function ProjectsPage() {
  return (
    <Suspense>
      <Projects />
    </Suspense>
  );
}
