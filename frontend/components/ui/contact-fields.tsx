"use client";

import { Button, Combobox, Input } from "@cloudflare/kumo";
import { PlusIcon } from "@phosphor-icons/react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useMemo, useState, type ChangeEvent } from "react";

import { useOptional } from "@/components/ui/optional";
import { ApiError } from "@/lib/api";
import { fold } from "@/lib/format";
import type { Province } from "@/lib/generated/places";

/** A person's contact as typed into the boxes; the api spells phone and email its own way and names the address. */
export interface Contact {
  phone: string;
  email: string;
  provinceCode: string;
  wardCode: string;
  addressLine: string;
}

type Field = keyof Contact;
type Size = "base" | "lg";

interface Place {
  code: string;
  name: string;
}

const FIELDS: readonly Field[] = ["phone", "email", "provinceCode", "wardCode", "addressLine"];
export const NO_CONTACT: Contact = { phone: "", email: "", provinceCode: "", wardCode: "", addressLine: "" };
// Official names lead with the unit's kind; people look a place up by what follows it.
const KIND = /^(Thành phố|Tỉnh|Phường|Xã|Đặc khu)\s+/u;
const kCollator = new Intl.Collator("vi");

/** The boxes as an account holds them; a missing field is an empty box. */
export function contactOf(person: {
  phone: string | null;
  email: string | null;
  provinceCode: string | null;
  wardCode: string | null;
  addressLine: string | null;
}): Contact {
  return {
    phone: person.phone ?? "",
    email: person.email ?? "",
    provinceCode: person.provinceCode ?? "",
    wardCode: person.wardCode ?? "",
    addressLine: person.addressLine ?? "",
  };
}

/** The filled boxes of a new account; an empty one is left out. */
export function contactBody(value: Contact): Partial<Contact> {
  return Object.fromEntries(FIELDS.flatMap((field) => (value[field].trim() ? [[field, value[field].trim()]] : [])));
}

/** Only the boxes that changed; an emptied one clears its field. */
export function contactPatch(value: Contact, before: Contact): Partial<Record<Field, string | null>> {
  return Object.fromEntries(FIELDS.flatMap((field) => (value[field].trim() === before[field].trim() ? [] : [[field, value[field].trim() || null]])));
}

/** The fields a VALIDATION_FAILED answer named, so each box can say what is wrong with it. */
export function refusedFields(fell: unknown): string[] {
  return fell instanceof ApiError && fell.code === "VALIDATION_FAILED" ? fell.fields : [];
}

/** What an address still lacks before the api would take it: once any part is given, a province and a ward (KEHOACH 10.5). */
export function addressGaps(value: Contact): string[] {
  if (!value.provinceCode && !value.wardCode && !value.addressLine.trim()) {
    return [];
  }
  return [...(value.provinceCode ? [] : ["provinceCode"]), ...(value.wardCode ? [] : ["wardCode"])];
}

function byName(one: Place, other: Place): number {
  return kCollator.compare(one.name.replace(KIND, ""), other.name.replace(KIND, ""));
}

// The catalogue weighs more than every other part of a form, so it loads only once an address is on screen.
function usePlaces(): readonly Province[] | null {
  const [places, setPlaces] = useState<readonly Province[] | null>(null);
  useEffect(() => {
    let live = true;
    void import("@/lib/generated/places").then((module) => {
      if (live) {
        setPlaces(module.PROVINCES);
      }
    });
    return () => {
      live = false;
    };
  }, []);
  return places;
}

function PlacePick({
  label,
  placeholder,
  places,
  value,
  onChange,
  disabled,
  error,
  size,
}: {
  label: string;
  placeholder: string;
  places: readonly Place[];
  value: string;
  onChange: (code: string) => void;
  disabled: boolean;
  error?: string;
  size?: Size;
}) {
  const common = useTranslations("common");
  const held = places.find((one) => one.code === value) ?? null;
  return (
    <Combobox
      items={places}
      value={held}
      onValueChange={(next) => onChange((next as Place | null)?.code ?? "")}
      itemToStringLabel={(one: Place) => one.name}
      isItemEqualToValue={(one: Place, other: Place) => one.code === other.code}
      filter={(one: Place, typed: string) => fold(one.name).includes(fold(typed.trim()))}
      label={label}
      error={error}
      disabled={disabled}
      size={size}
    >
      <Combobox.TriggerValue className="w-full" placeholder={placeholder} />
      <Combobox.Content>
        <Combobox.Input placeholder={common("search")} aria-label={label} />
        <Combobox.Empty>{common("noMatch")}</Combobox.Empty>
        <Combobox.List>
          {(one: Place) => (
            <Combobox.Item key={one.code} value={one}>
              {one.name}
            </Combobox.Item>
          )}
        </Combobox.List>
      </Combobox.Content>
    </Combobox>
  );
}

/** Province, then a ward of it, then one free line: the two-tier catalogue in force since 2025-07-01 (KEHOACH 10.12). */
function AddressFields({
  value,
  onChange,
  refused,
  size,
}: {
  value: Contact;
  onChange: (next: Contact) => void;
  refused: readonly string[];
  size?: Size;
}) {
  const t = useTranslations("contact");
  const optional = useOptional();
  const title = useId();
  const places = usePlaces();
  const provinces = useMemo(() => (places ? [...places].sort(byName) : []), [places]);
  const wards = useMemo(
    () => [...(places?.find((one) => one.code === value.provinceCode)?.wards ?? [])].sort(byName),
    [places, value.provinceCode],
  );
  const given = value.provinceCode !== "" || value.wardCode !== "" || value.addressLine.trim() !== "";
  return (
    <div role="group" aria-labelledby={title} className="flex min-w-0 flex-col gap-3">
      <div className="flex min-h-8 items-center justify-between gap-3">
        <span id={title} className="text-base font-medium text-kumo-default">
          {optional(t("address"))}
        </span>
        {given ? (
          <Button size="sm" variant="ghost" onClick={() => onChange({ ...value, provinceCode: "", wardCode: "", addressLine: "" })}>
            {t("addressClear")}
          </Button>
        ) : null}
      </div>
      <div className="grid gap-3 sm:grid-cols-2 sm:items-start">
        <PlacePick
          label={t("province")}
          placeholder={places ? t("provincePick") : t("loading")}
          places={provinces}
          value={value.provinceCode}
          onChange={(code) => onChange({ ...value, provinceCode: code, wardCode: code === value.provinceCode ? value.wardCode : "" })}
          disabled={!places}
          error={refused.includes("provinceCode") ? t("provinceMissing") : undefined}
          size={size}
        />
        <PlacePick
          label={t("ward")}
          placeholder={value.provinceCode ? t("wardPick") : t("wardFirst")}
          places={wards}
          value={value.wardCode}
          onChange={(code) => onChange({ ...value, wardCode: code })}
          disabled={!places || !value.provinceCode}
          error={refused.includes("wardCode") ? t("wardMissing") : undefined}
          size={size}
        />
      </div>
      <Input
        size={size}
        label={t("addressLine")}
        autoComplete="address-line1"
        placeholder={t("addressLineHint")}
        description={t("addressPrivate")}
        value={value.addressLine}
        onChange={(event) => onChange({ ...value, addressLine: event.target.value })}
      />
    </div>
  );
}

/** Phone, email and address. An end user signs in by phone, so theirs is required; staff need one of the two (KEHOACH 10.5). */
export function ContactFields({
  value,
  onChange,
  endUser,
  refused = [],
  address = true,
  folded = false,
  size,
}: {
  value: Contact;
  onChange: (next: Contact) => void;
  endUser: boolean;
  refused?: readonly string[];
  address?: boolean;
  /** Keeps email and address behind one button until pressed, filled or refused, for a form that needs only the phone. */
  folded?: boolean;
  size?: Size;
}) {
  const t = useTranslations("contact");
  const [opened, setOpened] = useState(false);
  const set = (field: Field) => (event: ChangeEvent<HTMLInputElement>) => onChange({ ...value, [field]: event.target.value });
  const extras = !folded || opened || refused.some((field) => field !== "phone") || FIELDS.some((field) => field !== "phone" && value[field] !== "");
  if (!extras) {
    return (
      <>
        <Input
          size={size}
          label={t("phone")}
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          required={endUser || undefined}
          description={endUser ? t("phoneSignsIn") : t("phoneOptional")}
          error={refused.includes("phone") ? t("phoneInvalid") : undefined}
          value={value.phone}
          onChange={set("phone")}
        />
        <div>
          <Button variant="ghost" size="sm" icon={PlusIcon} className="-ms-2" onClick={() => setOpened(true)}>
            {t(address ? "moreEmailAddress" : "moreEmail")}
          </Button>
        </div>
      </>
    );
  }
  return (
    <>
      <Input
        size={size}
        label={t("phone")}
        type="tel"
        inputMode="tel"
        autoComplete="tel"
        required={endUser || undefined}
        description={endUser ? t("phoneSignsIn") : t("phoneOptional")}
        error={refused.includes("phone") ? t("phoneInvalid") : undefined}
        value={value.phone}
        onChange={set("phone")}
      />
      <Input
        size={size}
        label={t("email")}
        type="email"
        autoComplete="email"
        autoCapitalize="none"
        spellCheck={false}
        description={endUser ? t("emailOptional") : t("emailOrPhone")}
        error={refused.includes("email") ? t("emailInvalid") : undefined}
        value={value.email}
        onChange={set("email")}
      />
      {address ? <AddressFields value={value} onChange={onChange} refused={refused} size={size} /> : null}
    </>
  );
}
