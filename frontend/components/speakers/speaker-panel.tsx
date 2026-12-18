"use client";

import { Banner, Button, Input, LayerDialog, Select, Textarea } from "@cloudflare/kumo";
import { FileAudioIcon, PencilSimpleIcon, TrashIcon, WarningCircleIcon, XCircleIcon } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";

import { ConsentPill, GENDERS, REGIONS, SPEAKER_KEYS, useVoice, type Gender, type Region, type SpeakerDetail } from "@/components/samples/shared";
import { SpeakerBoardWork } from "@/components/speakers/board-work";
import { Failed } from "@/components/ui/failed";
import { shownInline, useNotify } from "@/components/ui/notify";
import { useOptional } from "@/components/ui/optional";
import { Facts } from "@/components/ui/page";
import { SkeletonLine } from "@/components/ui/skeleton";
import { useRouter } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { useSession } from "@/lib/auth";
import { useFault } from "@/lib/fault";

const NONE = "";
// The consent somebody ticked on a board's page; the page shows the same sentence (KEHOACH 10.7).
const BOARD_PAGE_SCOPE = "BOARD_PAGE";

/** A recorder's consents, newest first, each with what it allows, its dates, who wrote it and a way to revoke it. */
export function ConsentList({ speaker, onChanged }: { speaker: SpeakerDetail; onChanged: () => void }) {
  const t = useTranslations("speakers");
  const format = useFormatter();
  const notify = useNotify();
  const erased = speaker.erasedAt !== null;
  const revoke = useMutation({
    mutationFn: (consentId: string) => api<SpeakerDetail>(`/speakers/${speaker.id}/consents/${consentId}/revoke`, { method: "POST" }),
    onSuccess: () => {
      notify.done(t("revoked"));
      onChanged();
    },
    onError: notify.failed,
  });
  if (speaker.consents.length === 0) {
    return <p className="m-0 p-4 text-kumo-subtle">{t("consentsNone")}</p>;
  }
  return (
    <ul className="m-0 flex list-none flex-col p-0">
      {speaker.consents.map((one) => (
        <li key={one.id} className="flex flex-wrap items-start justify-between gap-3 border-b border-kumo-hairline px-4 py-3 last:border-0">
          <span className="flex min-w-0 grow basis-64 flex-col gap-1">
            <span className="flex flex-wrap items-center gap-2">
              <ConsentPill state={one.state} />
              <span className="text-sm">{one.purposes.map((purpose) => t(`purpose_${purpose}`)).join(" · ")}</span>
            </span>
            <span className="text-sm text-pretty">{one.scope === BOARD_PAGE_SCOPE ? t("scopeBoardPage") : one.scope}</span>
            <span className="text-sm text-kumo-subtle">
              {one.expiresOn
                ? t("consentDates", {
                    signed: format.dateTime(new Date(one.signedOn), { dateStyle: "short" }),
                    ends: format.dateTime(new Date(one.expiresOn), { dateStyle: "short" }),
                  })
                : t("consentDatesOpen", { signed: format.dateTime(new Date(one.signedOn), { dateStyle: "short" }) })}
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
  );
}

/** The person's voice on the server and the boards they use (KEHOACH 10.18): the voiceprint of the extractor running,
 *  from how many seconds read; each board with when they joined, and since when they left one. */
function SpeakerVoice({ speaker }: { speaker: SpeakerDetail }) {
  const t = useTranslations("speakers");
  const format = useFormatter();
  const current = speaker.voiceprints.find((one) => one.current);
  const day = (at: string) => format.dateTime(new Date(at), "medium");
  return (
    <div className="flex flex-col gap-2">
      <span className="font-medium">{t("voiceTitle")}</span>
      <Facts
        rows={[
          [
            t("voiceprint"),
            current
              ? t("voiceprintLine", { seconds: Math.round(current.speechMs / 1000), day: day(current.createdAt) })
              : speaker.voiceprints.length > 0
                ? t("voiceprintOld")
                : t("voiceprintNone"),
          ],
          ...(speaker.formerCode ? [[t("formerCode"), speaker.formerCode] as [string, string]] : []),
          ...speaker.boards.map(
            (one) =>
              [
                one.name ?? one.deviceId,
                one.removedAt ? t("boardLeft", { day: day(one.removedAt) }) : t("boardSince", { day: day(one.addedAt) }),
              ] as [string, string],
          ),
        ]}
      />
    </div>
  );
}

/** A recorder opened in place over a Thu mẫu page (KEHOACH 10.12): who they are, their boards, samples and consents, and
 *  the same actions as their own page, without leaving the list. */
export function SpeakerDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const t = useTranslations("speakers");
  const common = useTranslations("common");
  const format = useFormatter();
  const voice = useVoice();
  const router = useRouter();
  const cache = useQueryClient();
  const { user } = useSession();
  const [editing, setEditing] = useState(false);
  const [erasing, setErasing] = useState(false);
  const speaker = useQuery({ queryKey: SPEAKER_KEYS.one(id), queryFn: () => api<SpeakerDetail>(`/speakers/${id}`) });
  const held = speaker.data;
  const reread = () => void cache.invalidateQueries({ queryKey: SPEAKER_KEYS.all });
  const erased = held?.erasedAt != null;
  return (
    <>
      <LayerDialog.Root open onOpenChange={(open) => (open ? null : onClose())}>
        <LayerDialog.Content size="xl" closeLabel={common("close")}>
          <LayerDialog.Title>{held ? `${held.name ?? t("erasedName")} · ${held.code}` : t("title")}</LayerDialog.Title>
          <LayerDialog.Description>{held ? voice(held) || t("voiceNone") : t("loading")}</LayerDialog.Description>
          <LayerDialog.Body>
            {speaker.isError ? (
              <Failed onRetry={() => void speaker.refetch()} error={speaker.error} />
            ) : !held ? (
              <SkeletonLine minWidth={40} maxWidth={80} />
            ) : (
              <div className="flex flex-col gap-5">
                <div className="flex flex-wrap items-center gap-2">
                  <ConsentPill state={held.consent} />
                  {!erased ? (
                    <>
                      <Button variant="secondary" size="sm" icon={PencilSimpleIcon} onClick={() => setEditing(true)}>
                        {t("edit")}
                      </Button>
                      {user?.role === "ADMIN" ? (
                        <Button variant="secondary-destructive" size="sm" icon={TrashIcon} onClick={() => setErasing(true)}>
                          {t("erase")}
                        </Button>
                      ) : null}
                    </>
                  ) : null}
                </div>
                <Facts
                  rows={[
                    [t("birthYear"), held.birthYear ? String(held.birthYear) : "—"],
                    [t("samples"), t("samplesLine", { total: held.samples, accepted: held.accepted, review: held.review, rejected: held.rejected })],
                    [t("added"), format.dateTime(new Date(held.createdAt), "medium")],
                  ]}
                />
                {!erased ? <SpeakerVoice speaker={held} /> : null}
                {!erased ? <SpeakerBoardWork speakerId={held.id} /> : null}
                <div className="flex flex-col gap-2">
                  <span className="font-medium">{t("consentsTitle")}</span>
                  <div className="rounded-lg border border-kumo-hairline">
                    <ConsentList speaker={held} onChanged={reread} />
                  </div>
                </div>
              </div>
            )}
          </LayerDialog.Body>
          <LayerDialog.Actions dismissLabel={common("close")}>
            <LayerDialog.Actions.Primary
              disabled={!held || held.samples === 0}
              onClick={() => {
                onClose();
                router.push(`/samples?speakerId=${id}`);
              }}
            >
              <FileAudioIcon size={16} aria-hidden /> {t("samplesOpen")}
            </LayerDialog.Actions.Primary>
          </LayerDialog.Actions>
        </LayerDialog.Content>
      </LayerDialog.Root>
      {editing && held ? <EditSpeaker speaker={held} onClose={() => setEditing(false)} onDone={reread} /> : null}
      {erasing && held ? <EraseSpeaker speaker={held} onClose={() => setErasing(false)} onDone={reread} /> : null}
    </>
  );
}

export function EditSpeaker({ speaker, onClose, onDone }: { speaker: SpeakerDetail; onClose: () => void; onDone: () => void }) {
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

export function EraseSpeaker({ speaker, onClose, onDone }: { speaker: SpeakerDetail; onClose: () => void; onDone: () => void }) {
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
