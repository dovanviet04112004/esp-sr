"use client";

import { Banner, Button, Link, LinkButton } from "@cloudflare/kumo";
import { CheckCircleIcon, WarningCircleIcon, WarningIcon } from "@phosphor-icons/react";
import { useTranslations } from "next-intl";
import { useEffect, useState, type FormEvent } from "react";

import { PASSWORD_MIN, PasswordField } from "@/components/ui/password-field";
import { useRouter } from "@/i18n/navigation";
import { api, ApiError } from "@/lib/api";
import { dropSession, markSignedOut, reopenSession, useSession } from "@/lib/auth";

// Literal keys, so a missing sentence breaks the build rather than the form.
const REFUSALS = {
  CREDENTIALS_REJECTED: "wrongCurrent",
  AUTH_LOCKED: "locked",
  VALIDATION_FAILED: "tooShort",
} as const;

/** A new password at the sign-in door, as face attendance keeps it; every browser signs out after, this one too. */
export default function ChangePasswordPage() {
  const t = useTranslations("changePassword");
  const router = useRouter();
  const { accessToken } = useSession();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [shown, setShown] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const mismatch = again !== "" && next !== again;

  // Signing this session out is the point, so the done card outlives the token.
  useEffect(() => {
    if (done || accessToken) {
      return;
    }
    void reopenSession().then((token) => {
      if (!token) {
        router.replace("/login");
      }
    });
  }, [done, accessToken, router]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || mismatch) {
      return;
    }
    setBusy(true);
    setRefused(null);
    try {
      await api<void>("/auth/password", { method: "POST", json: { current, next } });
      setCurrent("");
      setNext("");
      setAgain("");
      setDone(true);
      markSignedOut();
      dropSession();
    } catch (error) {
      const code = error instanceof ApiError ? error.code : "";
      setRefused(t(code in REFUSALS ? REFUSALS[code as keyof typeof REFUSALS] : "unavailable"));
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <div className="flex flex-col gap-6">
        <CheckCircleIcon size={40} weight="fill" className="text-kumo-success" aria-hidden />
        <div className="flex flex-col gap-2">
          <h1 className="m-0 text-3xl font-semibold text-kumo-default">{t("done")}</h1>
          <p className="text-lg text-pretty text-kumo-subtle">{t("doneHint")}</p>
        </div>
        <LinkButton href="/login" variant="primary" size="lg" className="w-full justify-center">
          {t("toLogin")}
        </LinkButton>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h1 className="m-0 text-3xl font-semibold text-kumo-default">{t("title")}</h1>
        <p className="text-lg text-pretty text-kumo-subtle">{t("lead")}</p>
      </div>
      <div className="flex flex-col gap-5">
        <PasswordField
          size="lg"
          label={t("current")}
          shown={shown}
          onShownChange={setShown}
          autoComplete="current-password"
          required
          value={current}
          onChange={(event) => setCurrent(event.target.value)}
        />
        <PasswordField
          size="lg"
          label={t("next")}
          description={t("hint", { count: PASSWORD_MIN })}
          shown={shown}
          toggle={false}
          autoComplete="new-password"
          required
          minLength={PASSWORD_MIN}
          strength
          value={next}
          onChange={(event) => setNext(event.target.value)}
        />
        <PasswordField
          size="lg"
          label={t("again")}
          error={mismatch ? t("mismatch") : undefined}
          shown={shown}
          toggle={false}
          autoComplete="new-password"
          required
          minLength={PASSWORD_MIN}
          aria-invalid={mismatch}
          value={again}
          onChange={(event) => setAgain(event.target.value)}
        />
      </div>
      <Banner variant="alert" size="sm" icon={<WarningIcon weight="fill" />} description={t("warn")} />
      {refused ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={refused} /> : null}
      <Button
        type="submit"
        variant="primary"
        size="lg"
        loading={busy}
        disabled={mismatch || again === ""}
        className="w-full justify-center"
      >
        {t("submit")}
      </Button>
      <p className="text-base">
        <Link href="/me">{t("back")}</Link>
      </p>
    </form>
  );
}
