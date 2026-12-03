"use client";

import { Button, LinkButton, Tabs } from "@cloudflare/kumo";
import { KeyIcon, SignOutIcon } from "@phosphor-icons/react";
import { useLocale, useTranslations } from "next-intl";
import { useTransition } from "react";

import { useSignOut } from "@/components/nav/account-menu";
import { PageHeader } from "@/components/ui/page";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { usePathname, useRouter } from "@/i18n/navigation";
import { routing, type Locale } from "@/i18n/routing";
import { useSession } from "@/lib/auth";
import { rememberLanguage } from "@/lib/theme";

const kCard = "flex max-w-(--width-read) flex-col gap-6 rounded-lg bg-kumo-base p-6 ring ring-kumo-line";

/** The reader's own account and settings, as face attendance's settings page; the account menu opens it (KEHOACH 10.12). */
export default function MePage() {
  const t = useTranslations("me");
  const nav = useTranslations("nav");
  const names = useTranslations("settings");
  const roles = useTranslations("roles");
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
            <p className="text-base font-medium">{t("account")}</p>
            <dl className="m-0 grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-base">
              <dt className="text-kumo-subtle">{t("name")}</dt>
              <dd className="m-0">{user.name}</dd>
              <dt className="text-kumo-subtle">{t("email")}</dt>
              <dd className="m-0 break-all">{user.email}</dd>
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
