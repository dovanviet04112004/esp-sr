"use client";

import { Banner, Button, Combobox, Input, LayerCard, Select, Textarea } from "@cloudflare/kumo";
import { SnowflakeIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { DATASET_KEYS, DATASET_ROLES, useRoleLine, type DatasetDetail, type DatasetPreview, type SampleSource } from "@/components/datasets/shared";
import { useCrumb } from "@/components/nav/breadcrumb";
import type { PhraseKind, PhraseRow, SpeakerRow } from "@/components/samples/shared";
import { BottomBar } from "@/components/ui/bottom-bar";
import { DateField } from "@/components/ui/date-field";
import { useSettled } from "@/components/ui/filter-bar";
import { shownInline, useNotify } from "@/components/ui/notify";
import { useOptional } from "@/components/ui/optional";
import { AsideCard, DeskOnly, PageHeader, PageLayout, usePhone } from "@/components/ui/page";
import { SkeletonLine } from "@/components/ui/skeleton";
import { useRouter } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { useFault } from "@/lib/fault";
import { fold } from "@/lib/format";
import type { Page } from "@/lib/socket";

// The api's own rule for a name, so the folder <name>_v<N> fits what a worker accepts.
const NAME = /^[a-z][a-z0-9_]{0,39}$/;
const KINDS: PhraseKind[] = ["WAKE", "COMMAND"];
const SOURCES: SampleSource[] = ["BROWSER", "BOARD"];
const PICK_MAX = 200;
const PERCENT = 100;

interface Choice {
  value: string;
  label: string;
}

interface Draft {
  name: string;
  note: string;
  kinds: string[];
  phrases: Choice[];
  speakers: Choice[];
  sources: string[];
  from: string;
  to: string;
  valPct: string;
  testPct: string;
}

const EMPTY: Draft = {
  name: "",
  note: "",
  kinds: [],
  phrases: [],
  speakers: [],
  sources: [],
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

/** Many of a long list, typed to filter, each choice a chip. */
function ManyPicker({
  label,
  choices,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  choices: Choice[];
  value: Choice[];
  onChange: (next: Choice[]) => void;
  placeholder: string;
}) {
  const common = useTranslations("common");
  return (
    <div className="min-w-0 @lg:col-span-2">
      <Combobox
        label={label}
        items={choices}
        value={value}
        multiple
        onValueChange={(next) => onChange((next as Choice[] | null) ?? [])}
        itemToStringLabel={(one: Choice) => one.label}
        isItemEqualToValue={(one: Choice, other: Choice) => one.value === other.value}
        filter={(one: Choice, typed: string) => fold(one.label).includes(fold(typed.trim()))}
      >
        <Combobox.TriggerMultipleWithInput
          className="w-full"
          placeholder={placeholder}
          renderItem={(one: Choice) => <Combobox.Chip key={one.value}>{one.label}</Combobox.Chip>}
        />
        <Combobox.Content className="max-h-72 overflow-y-auto">
          <Combobox.Empty>{common("noMatch")}</Combobox.Empty>
          <Combobox.List>
            {(one: Choice) => (
              <Combobox.Item key={one.value} value={one}>
                {one.label}
              </Combobox.Item>
            )}
          </Combobox.List>
        </Combobox.Content>
      </Combobox>
    </div>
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
  const set = (part: Partial<Draft>) => setDraft((held) => ({ ...held, ...part }));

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
  const phraseChoices = useMemo(
    () =>
      (phrases.data?.rows ?? []).map((one) => ({
        value: one.id,
        label: one.text,
      })),
    [phrases.data],
  );
  const speakerChoices = useMemo(
    () =>
      (speakers.data?.rows ?? [])
        .filter((one) => one.erasedAt === null)
        .map((one) => ({
          value: one.id,
          label: one.name ? `${one.name} · ${one.code}` : one.code,
        })),
    [speakers.data],
  );

  // A new version starts from the filter its last version was frozen with.
  useEffect(() => {
    const held = earlier.data;
    if (!held || filled.current) {
      return;
    }
    filled.current = true;
    setDraft({
      name: held.name,
      note: held.note ?? "",
      kinds: held.rule.kinds,
      phrases: held.rule.phrases.map((one) => ({
        value: one.id,
        label: one.text,
      })),
      speakers: held.rule.speakers.map((one) => ({
        value: one.id,
        label: one.code,
      })),
      sources: held.rule.sources,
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
    ...(draft.phrases.length ? { phraseIds: draft.phrases.map((one) => one.value) } : {}),
    ...(draft.speakers.length ? { speakerIds: draft.speakers.map((one) => one.value) } : {}),
    ...(draft.sources.length ? { sources: draft.sources } : {}),
    ...(draft.from ? { from: draft.from } : {}),
    ...(draft.to ? { to: draft.to } : {}),
    ...(val !== undefined ? { valShare: val } : {}),
    ...(test !== undefined ? { testShare: test } : {}),
  };
  const ready = NAME.test(draft.name) && !sharesBad;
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
  const items = shown?.roles.reduce((sum, one) => sum + one.items, 0) ?? 0;

  const freeze = useMutation({
    mutationFn: () => api<DatasetDetail>("/datasets", { method: "POST", json: body }),
    onSuccess: (made) => {
      void cache.invalidateQueries({ queryKey: DATASET_KEYS.all });
      notify.done(t("frozen", { folder: made.folder }));
      router.push(`/datasets?dataset=${made.id}`);
    },
    onError: shownInline,
  });

  return (
    <>
      <PageHeader title={t("newTitle")} description={t("newLead")} />
      <PageLayout
        aside={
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
              </div>
            )}
          </AsideCard>
        }
      >
        <form
          className="@container flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            freeze.mutate();
          }}
        >
          <Section title={t("nameTitle")} lead={t("nameLead")}>
            <Input
              label={t("name")}
              value={draft.name}
              autoCapitalize="none"
              spellCheck={false}
              description={t("nameHint")}
              error={nameBad ? t("nameBad") : undefined}
              onChange={(event) =>
                set({
                  name: event.target.value.toLowerCase().replace(/\s+/g, "_"),
                })
              }
            />
            <Textarea label={optional(t("note"))} rows={2} value={draft.note} onChange={(event) => set({ note: event.target.value })} />
          </Section>
          <Section title={t("pickTitle")} lead={t("pickLead")}>
            <Select
              label={t("kinds")}
              multiple
              value={draft.kinds}
              placeholder={t("all")}
              onValueChange={(next) => set({ kinds: (next as string[] | null) ?? [] })}
              renderValue={(held: string[]) => (held.length ? held.map((one) => t(`kind_${one}` as never)).join(", ") : t("all"))}
              className="w-full"
            >
              {KINDS.map((one) => (
                <Select.Option key={one} value={one}>
                  {t(`kind_${one}`)}
                </Select.Option>
              ))}
            </Select>
            <Select
              label={t("sources")}
              multiple
              value={draft.sources}
              placeholder={t("all")}
              onValueChange={(next) =>
                set({
                  sources: (next as string[] | null) ?? [],
                })
              }
              renderValue={(held: string[]) => (held.length ? held.map((one) => t(`source_${one}` as never)).join(", ") : t("all"))}
              className="w-full"
            >
              {SOURCES.map((one) => (
                <Select.Option key={one} value={one}>
                  {t(`source_${one}`)}
                </Select.Option>
              ))}
            </Select>
            <ManyPicker
              label={t("phrases")}
              choices={phraseChoices}
              value={draft.phrases}
              onChange={(next) => set({ phrases: next })}
              placeholder={t("all")}
            />
            <ManyPicker
              label={t("speakersPick")}
              choices={speakerChoices}
              value={draft.speakers}
              onChange={(next) => set({ speakers: next })}
              placeholder={t("all")}
            />
            <DateField label={t("from")} required={false} value={draft.from} max={draft.to || undefined} onChange={(next) => set({ from: next })} />
            <DateField label={t("to")} required={false} value={draft.to} min={draft.from || undefined} onChange={(next) => set({ to: next })} />
          </Section>
          <Section title={t("splitTitle")} lead={t("splitLead")}>
            <Input
              label={optional(t("valShare"))}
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
              label={optional(t("testShare"))}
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
          <BottomBar className="justify-end">
            {freeze.isError ? (
              <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(freeze.error)} className="w-full" />
            ) : null}
            <Button type="button" variant="secondary" disabled={freeze.isPending} onClick={() => router.push("/datasets")}>
              {common("cancel")}
            </Button>
            <Button
              type="submit"
              variant="primary"
              icon={SnowflakeIcon}
              loading={freeze.isPending}
              disabled={!ready || items === 0 || preview.isFetching}
            >
              {t("freeze")}
            </Button>
          </BottomBar>
        </form>
      </PageLayout>
    </>
  );
}

/** A new dataset frozen in one press from a filter over accepted samples, its split previewed as the form changes
 *  (KEHOACH 10.9), laid out as face attendance's create pages. */
export default function NewDatasetPage() {
  const t = useTranslations("datasets");
  const phone = usePhone();
  if (phone) {
    return <DeskOnly title={t("newTitle")} reason={t("newDeskOnly")} back={{ href: "/datasets", label: t("title") }} />;
  }
  return (
    <Suspense>
      <NewDataset />
    </Suspense>
  );
}
