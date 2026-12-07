"use client";

import { Banner, Button, Input, LayerCard, LayerDialog, LinkButton, TableOfContents, Tabs, useTableOfContentsActiveId } from "@cloudflare/kumo";
import { KeyIcon, PencilSimpleIcon, SignOutIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useMutation } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useState, useSyncExternalStore, useTransition, type ReactNode } from "react";

import { useSignOut } from "@/components/nav/account-menu";
import { NoticePreferences } from "@/components/notifications/notice-prefs";
import { PushDevices } from "@/components/notifications/push-devices";
import { PushSwitch } from "@/components/notifications/push-switch";
import { addressGaps, ContactFields, contactOf, contactPatch, refusedFields } from "@/components/ui/contact-fields";
import { shownInline, useNotify } from "@/components/ui/notify";
import { AsideCard, Facts, PageHeader, PageLayout } from "@/components/ui/page";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { usePathname, useRouter } from "@/i18n/navigation";
import { routing, type Locale } from "@/i18n/routing";
import { api } from "@/lib/api";
import { holdSession, sessionNow, useSession, type SessionUser } from "@/lib/auth";
import { useFault } from "@/lib/fault";
import { phoneShown } from "@/lib/format";
import { rememberLanguage } from "@/lib/theme";

// The top bar is 58 px and sticks, so a section scrolled to lands just under it.
const kTopBarPx = 72;
const kUserScroll = ["wheel", "touchmove", "keydown"] as const;

function onScroll(changed: () => void): () => void {
  window.addEventListener("scroll", changed, { passive: true });
  window.addEventListener("resize", changed);
  return () => {
    window.removeEventListener("scroll", changed);
    window.removeEventListener("resize", changed);
  };
}

function scrolledToEnd(): boolean {
  const end = document.documentElement.scrollHeight - window.innerHeight;
  return end > 2 && window.scrollY >= end - 2;
}

// Kumo lights the topmost section in view, so the short sections at the foot of the page never win by scrolling.
function useSectionSpy(ids: string[]) {
  const spy = useTableOfContentsActiveId({ ids, offset: kTopBarPx });
  const [picked, setPicked] = useState<string | null>(null);
  const atEnd = useSyncExternalStore(onScroll, scrolledToEnd, () => false);
  useEffect(() => {
    const release = () => setPicked(null);
    for (const type of kUserScroll) {
      window.addEventListener(type, release, { passive: true });
    }
    return () => {
      for (const type of kUserScroll) {
        window.removeEventListener(type, release);
      }
    };
  }, []);
  return {
    activeId: picked ?? (atEnd ? (ids.at(-1) ?? null) : spy.activeId),
    selectSection: (id: string) => {
      setPicked(id);
      spy.selectSection(id);
    },
  };
}

function Section({ id, title, lead, action, children }: { id: string; title: string; lead?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <LayerCard id={id} className="scroll-mt-20">
      <LayerCard.Secondary className="justify-between gap-3">
        <span>{title}</span>
        {action}
      </LayerCard.Secondary>
      <LayerCard.Primary className="flex flex-col items-start gap-3">
        {lead ? <p className="m-0 text-pretty text-kumo-subtle">{lead}</p> : null}
        {children}
      </LayerCard.Primary>
    </LayerCard>
  );
}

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
  const notices = useTranslations("notices");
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
  const [moving, startMoving] = useTransition();
  const sections = [
    { id: "account", title: t("account") },
    { id: "password", title: t("passwordTitle") },
    { id: "push", title: notices("pushTitle") },
    { id: "devices", title: notices("devicesTitle") },
    { id: "notices", title: notices("prefsTitle") },
    { id: "theme", title: t("theme") },
    { id: "language", title: t("language") },
  ];
  const { activeId, selectSection } = useSectionSpy(sections.map((one) => one.id));

  function choose(next: string) {
    if (next === locale || !routing.locales.includes(next as Locale)) {
      return;
    }
    rememberLanguage(next);
    startMoving(() => router.replace(here, { locale: next as Locale }));
  }

  return (
    <>
      <PageHeader title={t("title")} description={t("lead")} />
      <PageLayout
        aside={
          <div className="hidden md:block">
            <AsideCard title={t("onThisPage")}>
              <TableOfContents>
                <TableOfContents.List>
                  {sections.map((one) => (
                    <TableOfContents.Item
                      key={one.id}
                      href={`#${one.id}`}
                      active={(activeId ?? sections[0]?.id) === one.id}
                      onClick={() => selectSection(one.id)}
                    >
                      {one.title}
                    </TableOfContents.Item>
                  ))}
                </TableOfContents.List>
              </TableOfContents>
            </AsideCard>
          </div>
        }
      >
        <div className="flex flex-col gap-6">
          <Section
            id="account"
            title={t("account")}
            action={
              user ? (
                <Button variant="secondary" size="sm" icon={PencilSimpleIcon} onClick={() => setEditing(true)}>
                  {t("contactEdit")}
                </Button>
              ) : undefined
            }
          >
            {user ? (
              <div className="w-full">
                <Facts
                  rows={[
                    [t("name"), user.name],
                    [contact("phone"), <span key="p" className="tabular-nums">{user.phone ? phoneShown(user.phone) : common("empty")}</span>],
                    [contact("email"), <span key="e" className="break-all">{user.email ?? common("empty")}</span>],
                    [contact("address"), user.address ?? common("empty")],
                    [t("role"), roles(user.role)],
                  ]}
                />
              </div>
            ) : null}
          </Section>

          <Section id="password" title={t("passwordTitle")} lead={t("passwordLead")}>
            <div className="flex flex-wrap gap-2">
              <LinkButton href="/change-password" variant="secondary" icon={KeyIcon}>
                {t("passwordGo")}
              </LinkButton>
              <Button variant="secondary-destructive" icon={SignOutIcon} loading={out.leaving} onClick={out.start}>
                {nav("signOut")}
              </Button>
            </div>
          </Section>

          <Section id="push" title={notices("pushTitle")} lead={notices("pushLead")}>
            <PushSwitch />
          </Section>

          <Section id="devices" title={notices("devicesTitle")} lead={notices("devicesLead")}>
            <PushDevices />
          </Section>

          <Section id="notices" title={notices("prefsTitle")} lead={notices("prefsLead")}>
            <NoticePreferences />
          </Section>

          <Section id="theme" title={t("theme")} lead={t("themeLead")}>
            <ThemeToggle />
          </Section>

          <Section id="language" title={t("language")} lead={t("languageLead")}>
            <Tabs
              variant="segmented"
              value={locale}
              onValueChange={choose}
              tabs={routing.locales.map((code) => ({
                value: code,
                label: (
                  <span lang={code} className={moving ? "opacity-60" : undefined}>
                    {names(code)}
                  </span>
                ),
              }))}
            />
          </Section>
        </div>
      </PageLayout>
      {user && editing ? <EditOwn user={user} open onOpenChange={setEditing} /> : null}
    </>
  );
}
