"use client";

import { Banner, Button, Input, LayerCard, LayerDialog, Select, Textarea } from "@cloudflare/kumo";
import { FileAudioIcon, PencilSimpleIcon, PlusIcon, TrashIcon, WarningCircleIcon, XCircleIcon } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";

import { useCrumb } from "@/components/nav/breadcrumb";
import { consentBody, ConsentFields, consentReady, emptyConsent, type ConsentDraft } from "@/components/samples/consent-fields";
import { ConsentPill, GENDERS, localDay, REGIONS, SPEAKER_KEYS, type Gender, type Region, type SpeakerDetail } from "@/components/samples/shared";
import { SpeakerBoardWork } from "@/components/speakers/board-work";
import { Failed } from "@/components/ui/failed";
import { shownInline, useNotify } from "@/components/ui/notify";
import { useOptional } from "@/components/ui/optional";
import { AsideCard, Facts, PageHeader, PageLayout } from "@/components/ui/page";
import { SkeletonLine } from "@/components/ui/skeleton";
import { Link, useRouter } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { useSession } from "@/lib/auth";
import { useFault } from "@/lib/fault";

const kFactRows = 6;
const NONE = "";
// The consent somebody ticked on a board's page; the page shows the same sentence (KEHOACH 10.7).
const BOARD_PAGE_SCOPE = "BOARD_PAGE";

/** One speaker, as face attendance's employee page: consents and samples in the main column, the record and its
 *  actions on the right; erasing the voice is ADMIN's (KEHOACH 1.4, 10.12). */
export default function SpeakerPage() {
  const t = useTranslations("speakers");
  const format = useFormatter();
  const { id } = useParams<{ id: string }>();
  const { user } = useSession();
  const cache = useQueryClient();
  const notify = useNotify();
  const [editing, setEditing] = useState(false);
  const [signing, setSigning] = useState(false);
  const [erasing, setErasing] = useState(false);
  const speaker = useQuery({ queryKey: SPEAKER_KEYS.one(id), queryFn: () => api<SpeakerDetail>(`/speakers/${id}`) });
  const held = speaker.data;
  useCrumb(held ? (held.name ?? held.code) : undefined);
  const reread = () => void cache.invalidateQueries({ queryKey: SPEAKER_KEYS.all });

  const revoke = useMutation({
    mutationFn: (consentId: string) => api<SpeakerDetail>(`/speakers/${id}/consents/${consentId}/revoke`, { method: "POST" }),
    onSuccess: () => {
      notify.done(t("revoked"));
      reread();
    },
    onError: notify.failed,
  });

  if (speaker.isError) {
    return (
      <>
        <PageHeader title={t("title")} />
        <Failed onRetry={() => void speaker.refetch()} />
      </>
    );
  }

  const erased = held?.erasedAt != null;
  return (
    <>
      <PageHeader
        title={held ? (held.name ?? t("erasedName")) : t("title")}
        description={held ? <span className="font-mono text-base">{held.code}</span> : undefined}
        meta={held ? <ConsentPill state={held.consent} /> : undefined}
      />
      <PageLayout
        aside={
          <AsideCard title={t("factsTitle")}>
            {held ? (
              <Facts
                rows={[
                  [t("code"), <span key="c" className="font-mono">{held.code}</span>],
                  [t("gender"), held.gender ? t(`gender_${held.gender}`) : "—"],
                  [t("region"), held.region ? t(`regionOf_${held.region}`) : "—"],
                  [t("birthYear"), held.birthYear ? String(held.birthYear) : "—"],
                  [t("note"), held.note ?? "—"],
                  [t("added"), format.dateTime(new Date(held.createdAt), "medium")],
                  ...(held.erasedAt ? ([[t("erasedAt"), format.dateTime(new Date(held.erasedAt), "medium")]] as [string, string][]) : []),
                ]}
              />
            ) : (
              <div className="flex flex-col gap-3">
                {Array.from({ length: kFactRows }, (_, at) => (
                  <SkeletonLine key={at} minWidth={30} maxWidth={60} />
                ))}
              </div>
            )}
          </AsideCard>
        }
        extra={
          held && !erased ? (
            <AsideCard title={t("actionsTitle")}>
              <div className="flex flex-col">
                <Button variant="ghost" size="sm" icon={PencilSimpleIcon} className="justify-start" onClick={() => setEditing(true)}>
                  {t("edit")}
                </Button>
                <Button variant="ghost" size="sm" icon={PlusIcon} className="justify-start" onClick={() => setSigning(true)}>
                  {t("addConsent")}
                </Button>
                {user?.role === "ADMIN" ? (
                  <Button variant="ghost" size="sm" icon={TrashIcon} className="justify-start text-kumo-danger" onClick={() => setErasing(true)}>
                    {t("erase")}
                  </Button>
                ) : null}
              </div>
            </AsideCard>
          ) : undefined
        }
      >
        <div className="flex flex-col gap-6">
          {held && !erased ? <SpeakerBoardWork speakerId={held.id} /> : null}
          <LayerCard>
            <LayerCard.Secondary>{t("samplesTitle")}</LayerCard.Secondary>
            <LayerCard.Primary className="flex flex-col gap-3">
              {held ? (
                <>
                  <p className="m-0">{t("samplesLine", { total: held.samples, accepted: held.accepted, review: held.review, rejected: held.rejected })}</p>
                  {held.samples > 0 ? (
                    <Link href={`/samples?speakerId=${held.id}`} className="flex items-center gap-1.5 self-start text-sm text-kumo-link hover:underline">
                      <FileAudioIcon size={16} aria-hidden />
                      {t("samplesOpen")}
                    </Link>
                  ) : null}
                </>
              ) : (
                <SkeletonLine minWidth={40} maxWidth={80} />
              )}
            </LayerCard.Primary>
          </LayerCard>
          <LayerCard>
            <LayerCard.Secondary>{t("consentsTitle")}</LayerCard.Secondary>
            <LayerCard.Primary className="p-0">
              {!held ? (
                <div className="p-4">
                  <SkeletonLine minWidth={40} maxWidth={80} />
                </div>
              ) : held.consents.length === 0 ? (
                <p className="m-0 p-4 text-kumo-subtle">{t("consentsNone")}</p>
              ) : (
                <ul className="m-0 flex list-none flex-col p-0">
                  {held.consents.map((one) => (
                    <li key={one.id} className="flex flex-wrap items-start justify-between gap-3 border-b border-kumo-hairline px-4 py-3 last:border-0">
                      <span className="flex min-w-0 grow basis-64 flex-col gap-1">
                        <span className="flex flex-wrap items-center gap-2">
                          <ConsentPill state={one.state} />
                          <span className="text-sm">{one.purposes.map((purpose) => t(`purpose_${purpose}`)).join(" · ")}</span>
                        </span>
                        <span className="text-sm text-pretty">{one.scope === BOARD_PAGE_SCOPE ? t("scopeBoardPage") : one.scope}</span>
                        <span className="text-sm text-kumo-subtle">
                          {t("consentDates", {
                            signed: format.dateTime(new Date(one.signedOn), { dateStyle: "short" }),
                            ends: one.expiresOn ? format.dateTime(new Date(one.expiresOn), { dateStyle: "short" }) : t("noEnd"),
                          })}
                          {one.recordedBy ? ` · ${t("recordedBy", { name: one.recordedBy })}` : one.scope === BOARD_PAGE_SCOPE ? ` · ${t("tickedOnBoard")}` : null}
                        </span>
                      </span>
                      {one.revokedAt === null && !erased ? (
                        <Button variant="ghost" size="sm" icon={XCircleIcon} loading={revoke.isPending && revoke.variables === one.id} onClick={() => revoke.mutate(one.id)}>
                          {t("revoke")}
                        </Button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </LayerCard.Primary>
          </LayerCard>
        </div>
      </PageLayout>
      {editing && held ? <EditSpeaker speaker={held} onClose={() => setEditing(false)} onDone={reread} /> : null}
      {signing ? <AddConsent id={id} onClose={() => setSigning(false)} onDone={reread} /> : null}
      {erasing && held ? <EraseSpeaker speaker={held} onClose={() => setErasing(false)} onDone={reread} /> : null}
    </>
  );
}

function EditSpeaker({ speaker, onClose, onDone }: { speaker: SpeakerDetail; onClose: () => void; onDone: () => void }) {
  const t = useTranslations("speakers");
  const common = useTranslations("common");
  const notify = useNotify();
  const faultOf = useFault();
  const optional = useOptional();
  const [name, setName] = useState(speaker.name ?? "");
  const [gender, setGender] = useState<Gender | typeof NONE>(speaker.gender ?? NONE);
  const [region, setRegion] = useState<Region | typeof NONE>(speaker.region ?? NONE);
  const [birthYear, setBirthYear] = useState(speaker.birthYear ? String(speaker.birthYear) : "");
  const [note, setNote] = useState(speaker.note ?? "");
  const save = useMutation({
    mutationFn: () =>
      api<SpeakerDetail>(`/speakers/${speaker.id}`, {
        method: "PATCH",
        json: { name: name.trim(), ...(gender ? { gender } : {}), ...(region ? { region } : {}), ...(birthYear ? { birthYear: Number(birthYear) } : {}), note: note.trim() },
      }),
    onSuccess: () => {
      notify.done(t("saved"));
      onDone();
      onClose();
    },
    onError: shownInline,
  });
  return (
    <LayerDialog.Root open onOpenChange={(open) => (open ? null : onClose())} dismissDisabled={save.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("edit")}</LayerDialog.Title>
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            <Input label={t("name")} value={name} onChange={(event) => setName(event.target.value)} />
            <div className="grid gap-4 sm:grid-cols-3 sm:items-start">
              <Select
                label={optional(t("gender"))}
                value={gender}
                onValueChange={(next) => setGender((next as Gender | null) ?? NONE)}
                items={{ [NONE]: t("regionNone"), ...Object.fromEntries(GENDERS.map((one) => [one, t(`gender_${one}`)])) }}
                className="w-full"
              />
              <Select
                label={optional(t("region"))}
                value={region}
                onValueChange={(next) => setRegion((next as Region | null) ?? NONE)}
                items={{ [NONE]: t("regionNone"), ...Object.fromEntries(REGIONS.map((one) => [one, t(`region_${one}`)])) }}
                className="w-full"
              />
              <Input label={optional(t("birthYear"))} inputMode="numeric" value={birthYear} onChange={(event) => setBirthYear(event.target.value.replace(/\D/g, "").slice(0, 4))} />
            </div>
            <Textarea label={optional(t("note"))} rows={2} value={note} onChange={(event) => setNote(event.target.value)} />
            {save.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(save.error)} /> : null}
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary loading={save.isPending} disabled={name.trim() === ""} onClick={() => save.mutate()}>
            {t("save")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}

function AddConsent({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: () => void }) {
  const t = useTranslations("speakers");
  const common = useTranslations("common");
  const notify = useNotify();
  const faultOf = useFault();
  const [consent, setConsent] = useState<ConsentDraft>(() => emptyConsent(localDay()));
  const save = useMutation({
    mutationFn: () => api<SpeakerDetail>(`/speakers/${id}/consents`, { method: "POST", json: consentBody(consent) }),
    onSuccess: () => {
      notify.done(t("consentAdded"));
      onDone();
      onClose();
    },
    onError: shownInline,
  });
  return (
    <LayerDialog.Root open onOpenChange={(open) => (open ? null : onClose())} dismissDisabled={save.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("addConsent")}</LayerDialog.Title>
        <LayerDialog.Description>{t("addConsentLead")}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            <ConsentFields draft={consent} onChange={setConsent} />
            {save.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(save.error)} /> : null}
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary loading={save.isPending} disabled={!consentReady(consent)} onClick={() => save.mutate()}>
            {t("addConsent")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}

function EraseSpeaker({ speaker, onClose, onDone }: { speaker: SpeakerDetail; onClose: () => void; onDone: () => void }) {
  const t = useTranslations("speakers");
  const common = useTranslations("common");
  const notify = useNotify();
  const router = useRouter();
  const erase = useMutation({
    mutationFn: () => api<{ samples: number; files: number; datasets: number }>(`/speakers/${speaker.id}/erase`, { method: "POST" }),
    onSuccess: (done) => {
      notify.done(t("erased", { code: speaker.code, samples: done.samples, datasets: done.datasets }));
      onDone();
      onClose();
      router.refresh();
    },
    onError: notify.failed,
  });
  return (
    <LayerDialog.Alert open onOpenChange={(open) => (open ? null : onClose())} dismissDisabled={erase.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("eraseTitle", { name: speaker.name ?? speaker.code })}</LayerDialog.Title>
        <LayerDialog.Description>{t("eraseAsk", { count: speaker.samples })}</LayerDialog.Description>
        <LayerDialog.Body>
          <p className="m-0 text-sm text-pretty text-kumo-subtle">{t("eraseNote", { code: speaker.code })}</p>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary variant="destructive" loading={erase.isPending} onClick={() => erase.mutate()}>
            {t("erase")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Alert>
  );
}
