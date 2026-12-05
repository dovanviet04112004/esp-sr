"use client";

import { Checkbox, Textarea } from "@cloudflare/kumo";
import { useTranslations } from "next-intl";

import { DateField } from "@/components/ui/date-field";

import { CONSENT_PURPOSES, type ConsentPurpose } from "./shared";

/** A consent as a speaker signed it: purposes, scope in words, signing day and an optional end (KEHOACH 1.4). */
export interface ConsentDraft {
  purposes: ConsentPurpose[];
  scope: string;
  signedOn: string;
  expiresOn: string;
}

export function emptyConsent(today: string): ConsentDraft {
  return { purposes: ["TRAINING"], scope: "", signedOn: today, expiresOn: "" };
}

export function consentReady(draft: ConsentDraft): boolean {
  return draft.purposes.length > 0 && draft.scope.trim() !== "" && draft.signedOn !== "" && (draft.expiresOn === "" || draft.expiresOn >= draft.signedOn);
}

export function consentBody(draft: ConsentDraft) {
  return { purposes: draft.purposes, scope: draft.scope.trim(), signedOn: draft.signedOn, ...(draft.expiresOn ? { expiresOn: draft.expiresOn } : {}) };
}

/** The consent part of a form, shared by adding a speaker and adding a consent to one. */
export function ConsentFields({ draft, onChange }: { draft: ConsentDraft; onChange: (next: ConsentDraft) => void }) {
  const t = useTranslations("speakers");
  return (
    <div className="flex flex-col gap-4">
      <Checkbox.Group
        legend={t("purposes")}
        value={draft.purposes}
        onValueChange={(next: string[]) => onChange({ ...draft, purposes: next as ConsentPurpose[] })}
      >
        {CONSENT_PURPOSES.map((one) => (
          <Checkbox.Item key={one} value={one} label={t(`purpose_${one}`)} />
        ))}
      </Checkbox.Group>
      <Textarea label={t("scope")} description={t("scopeHint")} rows={2} value={draft.scope} onChange={(event) => onChange({ ...draft, scope: event.target.value })} />
      <div className="grid gap-4 sm:grid-cols-2 sm:items-start">
        <DateField label={t("signedOn")} value={draft.signedOn} onChange={(next) => onChange({ ...draft, signedOn: next })} />
        <DateField
          label={t("expiresOn")}
          description={t("expiresOnHint")}
          required={false}
          min={draft.signedOn}
          value={draft.expiresOn}
          onChange={(next) => onChange({ ...draft, expiresOn: next })}
        />
      </div>
    </div>
  );
}
