"use client";

import { Tabs } from "@cloudflare/kumo";
import { useLocale, useTranslations } from "next-intl";
import { useTransition } from "react";

import { PageHeader } from "@/components/ui/page";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { usePathname, useRouter } from "@/i18n/navigation";
import { routing, type Locale } from "@/i18n/routing";
import { rememberLanguage } from "@/lib/theme";

/** The reader's own settings: the phone's fifth tab, the top bar's account button elsewhere (KEHOACH 10.12). */
export default function MePage() {
  const t = useTranslations("me");
  const names = useTranslations("settings");
  const locale = useLocale();
  const here = usePathname();
  const router = useRouter();
  const [, startMoving] = useTransition();
  return (
    <>
      <PageHeader title={t("title")} description={t("lead")} />
      <div className="flex max-w-(--width-read) flex-col gap-6 rounded-lg bg-kumo-base p-6 ring ring-kumo-line">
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
    </>
  );
}
