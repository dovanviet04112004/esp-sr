"use client";

import { Banner, Button, Input } from "@cloudflare/kumo";
import { WarningCircleIcon } from "@phosphor-icons/react";
import { useTranslations } from "next-intl";
import { useState, type FormEvent } from "react";

import { useRouter } from "@/i18n/navigation";
import { env } from "@/lib/env";

/** Email and password against the api; the session it opens belongs to the auth module (KEHOACH 10.4). */
export default function LoginPage() {
  const t = useTranslations("login");
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setRefused(null);
    try {
      const res = await fetch(`${env.NEXT_PUBLIC_API_URL}/auth/login`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      if (res.ok) {
        router.replace("/overview");
        return;
      }
      setRefused(t(res.status === 401 ? "wrong" : "unavailable"));
    } catch {
      setRefused(t("unavailable"));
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
      <Input size="lg" label={t("email")} type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
      <Input
        size="lg"
        label={t("password")}
        type="password"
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
