"use client";

import { Banner, Button, Input, Tabs } from "@cloudflare/kumo";
import { CheckCircleIcon, SignOutIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useLocale, useTranslations } from "next-intl";
import { useState, useTransition, type FormEvent } from "react";

import { PageHeader } from "@/components/ui/page";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { usePathname, useRouter } from "@/i18n/navigation";
import { routing, type Locale } from "@/i18n/routing";
import { api, ApiError } from "@/lib/api";
import { holdSession, signOut, useSession, type SessionUser } from "@/lib/auth";
import { rememberLanguage } from "@/lib/theme";

const kCard = "flex max-w-(--width-read) flex-col gap-6 rounded-lg bg-kumo-base p-6 ring ring-kumo-line";
const PASSWORD_MIN = 10;

type Outcome = "changed" | "wrongCurrent" | "tooShort" | "failed";

function PasswordForm() {
  const t = useTranslations("me");
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (next.length < PASSWORD_MIN) {
      setOutcome("tooShort");
      return;
    }
    setBusy(true);
    try {
      holdSession(await api<{ accessToken: string; user: SessionUser }>("/auth/password", { method: "POST", json: { current, next } }));
      setCurrent("");
      setNext("");
      setOutcome("changed");
    } catch (error) {
      setOutcome(error instanceof ApiError && error.code === "CREDENTIALS_REJECTED" ? "wrongCurrent" : "failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <p className="text-base font-medium">{t("password")}</p>
      {outcome ? (
        <Banner
          variant={outcome === "changed" ? "default" : "error"}
          icon={outcome === "changed" ? <CheckCircleIcon weight="fill" /> : <WarningCircleIcon weight="fill" />}
          title={t(outcome)}
        />
      ) : null}
      <Input label={t("current")} type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
      <Input label={t("next")} type="password" autoComplete="new-password" required value={next} onChange={(e) => setNext(e.target.value)} />
      <Button type="submit" variant="secondary" loading={busy} className="self-start">
        {t("save")}
      </Button>
    </form>
  );
}

/** The reader's own account and settings: the phone reaches it from the top bar's account button (KEHOACH 10.12). */
export default function MePage() {
  const t = useTranslations("me");
  const names = useTranslations("settings");
  const roles = useTranslations("roles");
  const locale = useLocale();
  const here = usePathname();
  const router = useRouter();
  const { user } = useSession();
  const [, startMoving] = useTransition();
  return (
    <>
      <PageHeader title={t("title")} description={t("lead")} />
      <div className="flex flex-col gap-6">
        {user ? (
          <div className={kCard}>
            <p className="text-base font-medium">{t("account")}</p>
            <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-base">
              <dt className="text-kumo-subtle">{t("name")}</dt>
              <dd className="m-0">{user.name}</dd>
              <dt className="text-kumo-subtle">{t("email")}</dt>
              <dd className="m-0 break-all">{user.email}</dd>
              <dt className="text-kumo-subtle">{t("role")}</dt>
              <dd className="m-0">{roles(user.role)}</dd>
            </dl>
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
        <div className={kCard}>
          <PasswordForm />
        </div>
        <div className={kCard}>
          <div className="flex flex-col gap-2">
            <p className="text-base font-medium">{t("signOut")}</p>
            <p className="text-base text-kumo-subtle">{t("signOutLead")}</p>
          </div>
          <Button variant="secondary" icon={SignOutIcon} className="self-start" onClick={() => void signOut().then(() => router.replace("/login"))}>
            {t("signOut")}
          </Button>
        </div>
      </div>
    </>
  );
}
