"use client";

import { Banner, Button, Input, LayerDialog, LinkButton, Tabs } from "@cloudflare/kumo";
import { KeyIcon, PencilSimpleIcon, SignOutIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useMutation } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import { useState, useTransition } from "react";

import { useSignOut } from "@/components/nav/account-menu";
import { addressGaps, ContactFields, contactOf, contactPatch, refusedFields } from "@/components/ui/contact-fields";
import { shownInline, useNotify } from "@/components/ui/notify";
import { PageHeader } from "@/components/ui/page";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { usePathname, useRouter } from "@/i18n/navigation";
import { routing, type Locale } from "@/i18n/routing";
import { api } from "@/lib/api";
import { holdSession, sessionNow, useSession, type SessionUser } from "@/lib/auth";
import { useFault } from "@/lib/fault";
import { phoneShown } from "@/lib/format";
import { rememberLanguage } from "@/lib/theme";

const kCard = "flex max-w-(--width-read) flex-col gap-6 rounded-lg bg-kumo-base p-6 ring ring-kumo-line";

/** One's own name and contact; the session takes the saved account, so the top bar follows at once. */
function EditOwn({ user, open, onOpenChange }: { user: SessionUser; open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useTranslations("me");
  const common = useTranslations("common");
  const notify = useNotify();
  const faultOf = useFault();
  const held = contactOf(user);
  const [name, setName] = useState(user.name);
  const [contact, setContact] = useState(held);
  const endUser = user.role === "USER";
  const save = useMutation({
    mutationFn: () => api<SessionUser>("/users/me", { method: "PATCH", json: { name: name.trim(), ...contactPatch(contact, held) } }),
    onSuccess: (saved) => {
      const token = sessionNow().accessToken;
      if (token) {
        holdSession({ accessToken: token, user: saved });
      }
      notify.done(t("saved"));
      onOpenChange(false);
    },
    onError: shownInline,
  });
  const named = endUser ? contact.phone.trim() !== "" : contact.phone.trim() !== "" || contact.email.trim() !== "";
  const reachable = named && addressGaps(contact).length === 0;
  return (
    <LayerDialog.Root open={open} onOpenChange={onOpenChange} dismissDisabled={save.isPending}>
      <LayerDialog.Content closeLabel={common("close")}>
        <LayerDialog.Title>{t("contactEdit")}</LayerDialog.Title>
        <LayerDialog.Description>{t("contactLead")}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            <Input label={t("name")} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
            <ContactFields value={contact} onChange={setContact} endUser={endUser} refused={refusedFields(save.error)} />
            {save.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(save.error)} /> : null}
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary loading={save.isPending} disabled={!name.trim() || !reachable} onClick={() => save.mutate()}>
            {t("save")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}

/** The reader's own account and settings, as face attendance's settings page; the account menu opens it (KEHOACH 10.12). */
export default function MePage() {
  const t = useTranslations("me");
  const nav = useTranslations("nav");
  const names = useTranslations("settings");
  const roles = useTranslations("roles");
  const contact = useTranslations("contact");
  const common = useTranslations("common");
  const [editing, setEditing] = useState(false);
  const locale = useLocale();
  const here = usePathname();
  const router = useRouter();
  const { user } = useSession();
  const out = useSignOut();
  const [, startMoving] = useTransition();
  return (
    <>
      <PageHeader title={t("title")} description={t("lead")} />
      <div className="flex flex-col gap-6">
        {user ? (
          <div className={kCard}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-base font-medium">{t("account")}</p>
              <Button variant="secondary" size="sm" icon={PencilSimpleIcon} onClick={() => setEditing(true)}>
                {t("contactEdit")}
              </Button>
            </div>
            <dl className="m-0 grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-base">
              <dt className="text-kumo-subtle">{t("name")}</dt>
              <dd className="m-0">{user.name}</dd>
              <dt className="text-kumo-subtle">{contact("phone")}</dt>
              <dd className="m-0 tabular-nums">{user.phone ? phoneShown(user.phone) : common("empty")}</dd>
              <dt className="text-kumo-subtle">{contact("email")}</dt>
              <dd className="m-0 break-all">{user.email ?? common("empty")}</dd>
              <dt className="text-kumo-subtle">{contact("address")}</dt>
              <dd className="m-0">{user.address ?? common("empty")}</dd>
              <dt className="text-kumo-subtle">{t("role")}</dt>
              <dd className="m-0">{roles(user.role)}</dd>
            </dl>
            <div className="flex flex-col gap-3 border-t border-kumo-hairline pt-4">
              <p className="text-base font-medium">{t("passwordTitle")}</p>
              <p className="text-base text-kumo-subtle">{t("passwordLead")}</p>
              <div className="flex flex-wrap gap-2">
                <LinkButton href="/change-password" variant="secondary" icon={KeyIcon}>
                  {t("passwordGo")}
                </LinkButton>
                <Button variant="secondary-destructive" icon={SignOutIcon} loading={out.leaving} onClick={out.start}>
                  {nav("signOut")}
                </Button>
              </div>
            </div>
          </div>
        ) : null}
        {user && editing ? <EditOwn user={user} open onOpenChange={setEditing} /> : null}
        <div className={kCard}>
          <div className="flex flex-col gap-2">
            <p className="text-base font-medium">{t("theme")}</p>
            <ThemeToggle />
          </div>
          <div className="flex flex-col gap-2">
            <p className="text-base font-medium">{t("language")}</p>
            <Tabs
              variant="segmented"
              value={locale}
              onValueChange={(next) => {
                if (next === locale || !routing.locales.includes(next as Locale)) {
                  return;
                }
                rememberLanguage(next);
                startMoving(() => router.replace(here, { locale: next as Locale }));
              }}
              tabs={routing.locales.map((code) => ({ value: code, label: <span lang={code}>{names(code)}</span> }))}
            />
          </div>
        </div>
      </div>
    </>
  );
}
