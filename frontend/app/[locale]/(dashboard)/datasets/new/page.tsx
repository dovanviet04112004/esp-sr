"use client";

import { Banner, Button, Checkbox, Input, LayerCard, Select, Tabs, Textarea } from "@cloudflare/kumo";
import { SnowflakeIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Fragment, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import type { CommandSetDetail } from "@/components/commands/command-editor";
import { useCommandSets } from "@/components/commands/send-set";
import { DATASET_KEYS, DATASET_ROLES, useRoleLine, type DatasetDetail, type DatasetPreview } from "@/components/datasets/shared";
import { useCrumb } from "@/components/nav/breadcrumb";
import type { PhraseKind, PhraseRow, SpeakerRow } from "@/components/samples/shared";
import { DateField } from "@/components/ui/date-field";
import { useSettled } from "@/components/ui/filter-bar";
import { shownInline, useNotify } from "@/components/ui/notify";
import { useOptional } from "@/components/ui/optional";
import { BottomBar } from "@/components/ui/bottom-bar";
import { AsideCard, PageHeader, PageLayout, usePhone } from "@/components/ui/page";
import { SkeletonLine } from "@/components/ui/skeleton";
import { useRouter } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { useFault } from "@/lib/fault";
import { fold } from "@/lib/format";
import type { Page } from "@/lib/socket";

// The api's own rule for a name, so the folder <name>_v<N> fits what a worker accepts.
const NAME = /^[a-z][a-z0-9_]{0,39}$/;
const KINDS: PhraseKind[] = ["WAKE", "COMMAND"];
// The wake learns from its look-alikes too, as negatives (KEHOACH 10.9).
const KIND_SETS: Record<string, string[]> = { WAKE: ["WAKE", "WAKE_NEAR"], COMMAND: ["COMMAND"] };
const ALL_KINDS = "ALL";
const KIND_ORDER: PhraseKind[] = ["WAKE", "WAKE_NEAR", "COMMAND"];
// A name to start from, so the split shows before anyone types one; their own replaces it for good.
const SUGGESTED: Record<string, string> = { [ALL_KINDS]: "voice", WAKE: "wake", COMMAND: "command" };
const PICK_MAX = 200;
const PERCENT = 100;

interface Row {
  id: string;
  label: string;
  note: string;
  group?: string; // rows of one group sit together under its name
}

// null is every row of the list, so the rule names none and takes whatever matches.
type Picked = ReadonlySet<string> | null;

interface Draft {
  name: string;
  note: string;
  kinds: string[];
  phrases: Picked;
  speakers: Picked;
  from: string;
  to: string;
  valPct: string;
  testPct: string;
}

const EMPTY: Draft = {
  name: SUGGESTED[ALL_KINDS],
  note: "",
  kinds: [],
  phrases: null,
  speakers: null,
  from: "",
  to: "",
  valPct: "",
  testPct: "",
};

function share(pct: string): number | undefined {
  return pct.trim() === "" ? undefined : Number(pct) / PERCENT;
}

/** One row of the form as face attendance lays it: what the part is for on the left, its fields on the right. */
function Section({ title, lead, children }: { title: string; lead: string; children: ReactNode }) {
  return (
    <LayerCard className="grid gap-x-8 gap-y-5 p-5 @3xl:grid-cols-3 @3xl:p-6">
      <div className="flex flex-col gap-1.5">
        <h2 className="m-0 text-lg font-semibold text-kumo-default">{title}</h2>
        <p className="m-0 text-pretty text-kumo-subtle">{lead}</p>
      </div>
      <div className="grid min-w-0 items-start gap-x-4 gap-y-5 @lg:grid-cols-2 @3xl:col-span-2">{children}</div>
    </LayerCard>
  );
}

/** Many rows of a long list at once: every row ticked to start, a search, tick or untick all shown, more tools beside. */
function CheckList({
  label,
  search,
  rows,
  picked,
  onChange,
  tools,
}: {
  label: string;
  search: string;
  rows: Row[];
  picked: Picked;
  onChange: (next: Picked) => void;
  tools?: ReactNode;
}) {
  const t = useTranslations("datasets");
  const common = useTranslations("common");
  const [typed, setTyped] = useState("");
  const wanted = fold(typed.trim());
  const shown = rows.filter((one) => fold(one.label).includes(wanted));
  const on = (id: string) => picked === null || picked.has(id);
  const count = picked === null ? rows.length : rows.filter((one) => picked.has(one.id)).length;
  const settle = (next: Set<string>) => onChange(rows.every((one) => next.has(one.id)) ? null : next);
  const toggle = (id: string) => {
    const next = new Set(picked ?? rows.map((one) => one.id));
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    settle(next);
  };
  const tickShown = (tick: boolean) => {
    const next = new Set(picked ?? rows.map((one) => one.id));
    shown.forEach((one) => (tick ? next.add(one.id) : next.delete(one.id)));
    settle(next);
  };
  return (
    <div className="flex min-w-0 flex-col gap-2 @lg:col-span-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="font-medium text-kumo-default">{label}</span>
        <span className={`text-sm tabular-nums ${count === 0 ? "text-kumo-danger" : "text-kumo-subtle"}`}>
          {count === 0 ? t("pickedNone") : t("pickedOf", { count, total: rows.length })}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Input aria-label={search} placeholder={search} value={typed} onChange={(event) => setTyped(event.target.value)} className="min-w-48 flex-1" />
        {tools}
        <Button type="button" size="sm" variant="secondary" disabled={shown.length === 0} onClick={() => tickShown(true)}>
          {wanted ? t("tickShown", { count: shown.length }) : t("tickAll")}
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={shown.length === 0} onClick={() => tickShown(false)}>
          {wanted ? t("untickShown", { count: shown.length }) : t("untickAll")}
        </Button>
      </div>
      <ul className="m-0 grid max-h-80 list-none grid-cols-1 content-start gap-x-4 overflow-y-auto rounded-lg border border-kumo-hairline p-1.5 @2xl:grid-cols-2">
        {shown.map((one, at) => (
          <Fragment key={one.id}>
            {one.group && one.group !== shown[at - 1]?.group ? (
              <li className="col-span-full px-2 pt-2 pb-1 text-sm font-medium text-kumo-subtle">{one.group}</li>
            ) : null}
            <li className="min-w-0">
              <label className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-kumo-tint">
                <Checkbox checked={on(one.id)} onCheckedChange={() => toggle(one.id)} aria-label={one.label} />
                <span className="min-w-0 flex-1 truncate">{one.label}</span>
                <span className="shrink-0 text-sm text-kumo-subtle tabular-nums">{one.note}</span>
              </label>
            </li>
          </Fragment>
        ))}
        {shown.length === 0 ? <li className="px-2 py-1.5 text-kumo-subtle">{common("noMatch")}</li> : null}
      </ul>
    </div>
  );
}

/** Tick the commands of one command set: the phrases whose command the set holds. */
function BySet({ rows, onPick }: { rows: PhraseRow[]; onPick: (next: Picked) => void }) {
  const t = useTranslations("datasets");
  const sets = useCommandSets();
  const [setId, setSetId] = useState("");
  if (!sets.data || sets.data.rows.length === 0) {
    return null;
  }
  const choose = async (next: string) => {
    setSetId(next);
    if (next === "") {
      onPick(null);
      return;
    }
    const held = await api<CommandSetDetail>(`/command-sets/${next}`);
    const ids = new Set(held.commands.map((one) => one.id));
    onPick(new Set(rows.filter((one) => one.commandId !== null && ids.has(one.commandId)).map((one) => one.id)));
  };
  return (
    <Select
      aria-label={t("bySet")}
      value={setId}
      onValueChange={(next) => void choose(String(next ?? ""))}
      items={{ "": t("bySetNone"), ...Object.fromEntries(sets.data.rows.map((one) => [one.id, t("bySetOne", { name: one.name })])) }}
      className="min-w-48"
    />
  );
}

function NewDataset() {
  const t = useTranslations("datasets");
  const common = useTranslations("common");
  const router = useRouter();
  const cache = useQueryClient();
  const notify = useNotify();
  const faultOf = useFault();
  const optional = useOptional();
  const roleLine = useRoleLine();
  const from = useSearchParams().get("from");
  useCrumb(t("newCrumb"));
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const filled = useRef(false);
  const named = useRef(false);
  const set = (part: Partial<Draft>) => setDraft((held) => ({ ...held, ...part }));
  const kind = KINDS.find((one) => draft.kinds.length > 0 && draft.kinds.every((held) => KIND_SETS[one]?.includes(held))) ?? ALL_KINDS;

  const phrases = useQuery({
    queryKey: ["phrases", "pick"],
    queryFn: () => api<Page<PhraseRow>>(`/phrases?take=${PICK_MAX}`),
  });
  const speakers = useQuery({
    queryKey: ["speakers", "pick"],
    queryFn: () => api<Page<SpeakerRow>>(`/speakers?take=${PICK_MAX}`),
  });
  const earlier = useQuery({
    queryKey: DATASET_KEYS.one(from ?? ""),
    queryFn: () => api<DatasetDetail>(`/datasets/${from}`),
    enabled: from !== null,
  });
  const kindPhrases = useMemo(
    () => (phrases.data?.rows ?? []).filter((one) => kind === ALL_KINDS || KIND_SETS[kind]?.includes(one.kind)),
    [phrases.data, kind],
  );
  const phraseRows = useMemo(
    () =>
      [...kindPhrases]
        .sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.text.localeCompare(b.text, "vi"))
        .map((one) => ({
          id: one.id,
          label: one.text,
          note: t("pickNote", { accepted: one.accepted }),
          group: t(`kind_${one.kind}`),
        })),
    [kindPhrases, t],
  );
  const chooseKind = (next: string) =>
    setDraft((held) => ({
      ...held,
      kinds: next === ALL_KINDS ? [] : (KIND_SETS[next] ?? []),
      name: named.current ? held.name : SUGGESTED[next],
      phrases: null,
    }));
  const speakerRows = useMemo(
    () =>
      (speakers.data?.rows ?? [])
        .filter((one) => one.erasedAt === null)
        .map((one) => ({ id: one.id, label: one.name ? `${one.name} · ${one.code}` : one.code, note: t("pickNote", { accepted: one.accepted }) })),
    [speakers.data, t],
  );

  // A new version starts from the filter its last version was frozen with.
  useEffect(() => {
    const held = earlier.data;
    if (!held || filled.current) {
      return;
    }
    filled.current = true;
    named.current = true;
    setDraft({
      name: held.name,
      note: held.note ?? "",
      kinds: held.rule.kinds,
      phrases: held.rule.phrases.length > 0 ? new Set(held.rule.phrases.map((one) => one.id)) : null,
      speakers: held.rule.speakers.length > 0 ? new Set(held.rule.speakers.map((one) => one.id)) : null,
      from: held.rule.from ?? "",
      to: held.rule.to ?? "",
      valPct: String(Math.round(held.valShare * PERCENT)),
      testPct: String(Math.round(held.testShare * PERCENT)),
    });
  }, [earlier.data]);

  const nameBad = draft.name !== "" && !NAME.test(draft.name);
  const val = share(draft.valPct);
  const test = share(draft.testPct);
  const sharesBad =
    (val ?? 0) + (test ?? 0) > 1 || (val !== undefined && (Number.isNaN(val) || val > 0.5)) || (test !== undefined && Number.isNaN(test));
  const body = {
    name: draft.name,
    ...(draft.note.trim() ? { note: draft.note.trim() } : {}),
    ...(draft.kinds.length ? { kinds: draft.kinds } : {}),
    ...(draft.phrases ? { phraseIds: [...draft.phrases] } : {}),
    ...(draft.speakers ? { speakerIds: [...draft.speakers] } : {}),
    ...(draft.from ? { from: draft.from } : {}),
    ...(draft.to ? { to: draft.to } : {}),
    ...(val !== undefined ? { valShare: val } : {}),
    ...(test !== undefined ? { testShare: test } : {}),
  };
  // An empty list would read as every row to the api: none ticked previews nothing.
  const noneTicked = draft.phrases?.size === 0 || draft.speakers?.size === 0;
  const ready = NAME.test(draft.name) && !sharesBad && !noneTicked;
  const asked = useSettled(ready ? JSON.stringify({ ...body, note: undefined }) : "");
  const preview = useQuery({
    queryKey: ["datasets", "preview", asked],
    queryFn: () =>
      api<DatasetPreview>("/datasets/preview", {
        method: "POST",
        json: JSON.parse(asked),
      }),
    enabled: asked !== "",
    placeholderData: keepPreviousData,
  });
  const shown = asked !== "" ? preview.data : undefined;
  const total = (shown?.roles ?? []).reduce(
    (sum, one) => ({ ...sum, items: sum.items + one.items, speakers: sum.speakers + one.speakers, seconds: sum.seconds + one.seconds }),
    { role: "TRAIN" as const, items: 0, speakers: 0, seconds: 0 },
  );
  const items = total.items;

  const phone = usePhone();
  const freeze = useMutation({
    mutationFn: () => api<DatasetDetail>("/datasets", { method: "POST", json: body }),
    onSuccess: (made) => {
      void cache.invalidateQueries({ queryKey: DATASET_KEYS.all });
      notify.done(t("frozen", { folder: made.folder }));
      router.push(`/datasets?dataset=${made.id}`);
    },
    onError: shownInline,
  });

  const actions = (
    <>
      <Button type="button" variant="secondary" disabled={freeze.isPending} onClick={() => router.push("/datasets")}>
        {common("cancel")}
      </Button>
      <Button
        type="button"
        variant="primary"
        icon={SnowflakeIcon}
        loading={freeze.isPending}
        disabled={!ready || items === 0 || preview.isFetching || shown?.roomSeen === true}
        onClick={() => freeze.mutate()}
      >
        {t("freeze")}
      </Button>
    </>
  );

  return (
    <>
      <PageHeader title={t("newTitle")} description={t("newLead")} />
      <PageLayout
        aside={
          <>
          <AsideCard title={t("previewTitle")}>
            {!shown ? (
              preview.isFetching ? (
                <div className="flex flex-col gap-3">
                  <SkeletonLine minWidth={40} maxWidth={70} />
                  <SkeletonLine minWidth={50} maxWidth={90} />
                </div>
              ) : (
                <p className="m-0 text-kumo-subtle">{t("previewNone")}</p>
              )
            ) : (
              <div className="flex flex-col gap-4">
                <p className="m-0 font-mono text-sm">{shown.folder}</p>
                <ul className="m-0 flex list-none flex-col gap-2 p-0">
                  <li className="flex flex-col border-b border-kumo-hairline pb-2">
                    <span className="font-semibold">{t("previewTotal")}</span>
                    <span className="text-sm text-kumo-subtle tabular-nums">{roleLine(total)}</span>
                  </li>
                  {DATASET_ROLES.map((role) => {
                    const one = shown.roles.find((row) => row.role === role);
                    return one ? (
                      <li key={role} className="flex flex-col">
                        <span className="font-medium">{t(`role_${role}`)}</span>
                        <span className="text-sm text-kumo-subtle tabular-nums">{roleLine(one)}</span>
                      </li>
                    ) : null;
                  })}
                </ul>
                {shown.leftOut.length > 0 ? (
                  <div className="flex flex-col gap-1">
                    <span className="font-medium">{t("leftOutTitle")}</span>
                    {shown.leftOut.map((one) => (
                      <span key={one.reason} className="text-sm text-kumo-subtle">
                        {t("leftOutLine", {
                          reason: t(`reason_${one.reason}` as never),
                          items: one.items,
                        })}
                      </span>
                    ))}
                  </div>
                ) : null}
                {items === 0 ? <p className="m-0 text-sm text-kumo-warning">{t("nothing")}</p> : null}
                {shown.roomSeen ? (
                  <Banner
                    variant="alert"
                    icon={<WarningCircleIcon weight="fill" />}
                    title={t("roomSeen")}
                    description={t("roomSeenHint", { boards: shown.testBoards.join(", ") })}
                  />
                ) : null}
              </div>
            )}
          </AsideCard>
          {freeze.isError ? (
            <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(freeze.error)} className="w-full" />
          ) : null}
          {phone ? null : <div className="flex justify-end gap-2">{actions}</div>}
          </>
        }
      >
        <form
          className="@container flex flex-col gap-4"
          onSubmit={(event) => event.preventDefault()}
        >
          <Section title={t("nameTitle")} lead={t("nameLead")}>
            <Input
              label={t("name")}
              value={draft.name}
              autoCapitalize="none"
              spellCheck={false}
              description={t("nameHint")}
              error={nameBad ? t("nameBad") : undefined}
              onChange={(event) => {
                named.current = true;
                set({ name: event.target.value.toLowerCase().replace(/\s+/g, "_") });
              }}
            />
            <Textarea label={optional(t("note"))} rows={2} value={draft.note} onChange={(event) => set({ note: event.target.value })} />
          </Section>
          <Section title={t("pickTitle")} lead={t("pickLead")}>
            <div className="flex min-w-0 flex-col gap-1.5 @lg:col-span-2">
              <span className="font-medium text-kumo-default">{t("kinds")}</span>
              <Tabs
                variant="segmented"
                value={kind}
                onValueChange={chooseKind}
                tabs={[ALL_KINDS, ...KINDS].map((one) => ({ value: one, label: one === ALL_KINDS ? t("all") : t(`kind_${one}`) }))}
              />
            </div>
            <CheckList
              label={t("phrases")}
              search={t("phrasesSearch")}
              rows={phraseRows}
              picked={draft.phrases}
              onChange={(next) => set({ phrases: next })}
              tools={kind === "WAKE" ? null : <BySet rows={kindPhrases} onPick={(next) => set({ phrases: next })} />}
            />
            <CheckList
              label={t("speakersPick")}
              search={t("speakersSearch")}
              rows={speakerRows}
              picked={draft.speakers}
              onChange={(next) => set({ speakers: next })}
            />
            <DateField label={t("from")} required={false} value={draft.from} max={draft.to || undefined} onChange={(next) => set({ from: next })} />
            <DateField label={t("to")} required={false} value={draft.to} min={draft.from || undefined} onChange={(next) => set({ to: next })} />
          </Section>
          <Section title={t("splitTitle")} lead={t("splitLead")}>
            <Input
              label={t("valShare")}
              inputMode="numeric"
              placeholder={shown ? String(Math.round(shown.valShare * PERCENT)) : undefined}
              value={draft.valPct}
              error={sharesBad ? t("sharesBad") : undefined}
              onChange={(event) =>
                set({
                  valPct: event.target.value.replace(/\D/g, "").slice(0, 3),
                })
              }
            />
            <Input
              label={t("testShare")}
              inputMode="numeric"
              placeholder={shown ? String(Math.round(shown.testShare * PERCENT)) : undefined}
              value={draft.testPct}
              onChange={(event) =>
                set({
                  testPct: event.target.value.replace(/\D/g, "").slice(0, 3),
                })
              }
            />
          </Section>
        </form>
      </PageLayout>
      {phone ? (
        <BottomBar pinned className="justify-between">
          <span className="text-sm text-kumo-subtle tabular-nums">{shown ? roleLine(total) : t("previewNone")}</span>
          <div className="flex gap-2">{actions}</div>
        </BottomBar>
      ) : null}
    </>
  );
}

/** A new dataset frozen in one press from a filter over accepted samples, its split previewed as the form changes
 *  (KEHOACH 10.9), laid out as face attendance's create pages; on a phone the freeze sits at the thumb. */
export default function NewDatasetPage() {
  return (
    <Suspense>
      <NewDataset />
    </Suspense>
  );
}
