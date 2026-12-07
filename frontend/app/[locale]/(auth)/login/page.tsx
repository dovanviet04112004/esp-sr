"use client";

import { Banner, Button, Input } from "@cloudflare/kumo";
import { WarningCircleIcon } from "@phosphor-icons/react";
import { useTranslations } from "next-intl";
import { useState, type FormEvent } from "react";

import { PasswordField } from "@/components/ui/password-field";
import { useRouter } from "@/i18n/navigation";
import { ApiError, signIn } from "@/lib/api";

// Literal keys, so a missing sentence breaks the build rather than the form.
const REFUSALS = {
  CREDENTIALS_REJECTED: "wrong",
  AUTH_LOCKED: "locked",
  RATE_LIMITED: "tooMany",
} as const;

/** Email and password against the api; the session it opens belongs to the auth module (KEHOACH 10.4). */
export default function LoginPage() {
  const t = useTranslations("login");
  const router = useRouter();
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setRefused(null);
    try {
      await signIn(login, password);
      router.replace("/overview");
    } catch (error) {
      const code = error instanceof ApiError ? error.code : "";
      setRefused(t(code in REFUSALS ? REFUSALS[code as keyof typeof REFUSALS] : "unavailable"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-5">
      <div className="flex flex-col gap-1.5">
        <h1 className="m-0 text-2xl font-semibold text-kumo-default">{t("title")}</h1>
        <p className="text-base text-pretty text-kumo-subtle">{t("lead")}</p>
      </div>
      {refused ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={refused} /> : null}
      <Input
        size="lg"
        label={t("login")}
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        required
        value={login}
        onChange={(e) => setLogin(e.target.value)}
      />
      <PasswordField
        size="lg"
        label={t("password")}
        autoComplete="current-password"
        required
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      <Button type="submit" variant="primary" size="lg" loading={busy} className="w-full justify-center">
        {t("submit")}
      </Button>
    </form>
  );
}
