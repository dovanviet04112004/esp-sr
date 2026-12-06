"use client";

import { Banner, Button, Input, LinkButton, Tabs } from "@cloudflare/kumo";
import { CpuIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Suspense, useEffect, useState, type FormEvent, type ReactNode } from "react";

import { ChipLabel } from "@/components/devices/shared";
import { addressGaps, contactBody, ContactFields, NO_CONTACT, refusedFields } from "@/components/ui/contact-fields";
import { useNotify } from "@/components/ui/notify";
import { PASSWORD_MIN, PasswordField } from "@/components/ui/password-field";
import { SkeletonLine } from "@/components/ui/skeleton";
import { useRouter } from "@/i18n/navigation";
import { api, ApiError, signIn } from "@/lib/api";
import { holdSession, markSignedIn, reopenSession, signOut, useSession, type SessionUser } from "@/lib/auth";
import { useFault } from "@/lib/fault";
import { reachOf } from "@/lib/format";

// The shape of a claim code (KEHOACH 10.14); anything else is a broken link and never reaches the api.
const CODE = /^[A-Za-z0-9_-]{43}$/;

// Literal keys, so a missing sentence breaks the build rather than the form.
const REFUSALS = {
  EMAIL_TAKEN: "emailTaken",
  PHONE_TAKEN: "phoneTaken",
  CREDENTIALS_REJECTED: "wrong",
  AUTH_LOCKED: "locked",
  CLAIM_TAKEN: "taken",
} as const;

interface Board {
  deviceId: string;
  name: string | null;
  chip: string | null;
  board: string | null;
}

interface Signed {
  accessToken: string;
  user: SessionUser;
  deviceId: string;
}

type Dead = "invalid" | "tooMany";

function deadOf(fell: unknown): Dead | null {
  const code = fell instanceof ApiError ? fell.code : "";
  return code === "CLAIM_INVALID" ? "invalid" : code === "RATE_LIMITED" ? "tooMany" : null;
}

function Heading({ title, lead }: { title: string; lead: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <h1 className="m-0 text-2xl font-semibold text-kumo-default">{title}</h1>
      <p className="text-base text-pretty text-kumo-subtle">{lead}</p>
    </div>
  );
}

function BoardBox({ board }: { board: Board | undefined }) {
  return (
    <div className="flex items-center gap-3 rounded-lg border border-kumo-hairline bg-kumo-base p-4">
      <CpuIcon size={28} className="shrink-0 text-kumo-subtle" aria-hidden />
      {board ? (
        <div className="flex min-w-0 flex-col">
          <span className="truncate font-medium text-kumo-default">{board.name ?? board.deviceId}</span>
          {board.name ? <span className="truncate font-mono text-sm text-kumo-subtle">{board.deviceId}</span> : null}
          <span className="text-sm text-kumo-subtle">
            <ChipLabel chip={board.chip} board={board.board} />
          </span>
        </div>
      ) : (
        <div className="flex flex-1 flex-col gap-2">
          <SkeletonLine minWidth={40} maxWidth={60} />
          <SkeletonLine minWidth={25} maxWidth={40} />
        </div>
      )}
    </div>
  );
}

function DeadLink({ why }: { why: Dead }) {
  const t = useTranslations("claim");
  return (
    <div className="flex flex-col gap-6">
      <WarningCircleIcon size={40} weight="fill" className="text-kumo-danger" aria-hidden />
      <Heading title={t(why === "invalid" ? "invalidTitle" : "tooManyTitle")} lead={t(why === "invalid" ? "invalidLead" : "tooManyLead")} />
      <LinkButton href="/login" variant="secondary" size="lg" className="w-full justify-center">
        {t("toLogin")}
      </LinkButton>
    </div>
  );
}

/** A new USER account made from the link, signed in at once. */
function NewAccount({
  code,
  onClaimed,
  onDead,
  onHave,
}: {
  code: string;
  onClaimed: (deviceId: string) => void;
  onDead: (why: Dead) => void;
  /** Opens Đã có tài khoản with this login typed in, when the phone or email already has an account. */
  onHave: (login: string) => void;
}) {
  const t = useTranslations("claim");
  const faultOf = useFault();
  const [name, setName] = useState("");
  const [contact, setContact] = useState(NO_CONTACT);
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const [taken, setTaken] = useState<string | null>(null);
  const [wrongFields, setWrongFields] = useState<string[]>([]);
  const mismatch = again !== "" && password !== again;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || mismatch) {
      return;
    }
    const gaps = addressGaps(contact);
    setWrongFields(gaps);
    if (gaps.length > 0) {
      return;
    }
    setBusy(true);
    setRefused(null);
    setTaken(null);
    try {
      const view = await api<Signed>("/claims/sign-up", { method: "POST", json: { code, name: name.trim(), password, ...contactBody(contact) } });
      markSignedIn();
      holdSession(view);
      onClaimed(view.deviceId);
    } catch (fell) {
      const dead = deadOf(fell);
      if (dead) {
        onDead(dead);
        return;
      }
      const fields = refusedFields(fell);
      if (fields.length > 0) {
        setWrongFields(fields);
        return;
      }
      const code = fell instanceof ApiError ? fell.code : "";
      setRefused(code in REFUSALS ? t(REFUSALS[code as keyof typeof REFUSALS]) : faultOf(fell));
      setTaken(code === "PHONE_TAKEN" ? contact.phone.trim() : code === "EMAIL_TAKEN" ? contact.email.trim() : null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-5">
      <Input size="lg" label={t("name")} autoComplete="name" required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
      <ContactFields size="lg" value={contact} onChange={setContact} endUser folded refused={wrongFields} />
      <PasswordField
        size="lg"
        label={t("password")}
        description={t("passwordHint", { count: PASSWORD_MIN })}
        shown={shown}
        onShownChange={setShown}
        autoComplete="new-password"
        required
        minLength={PASSWORD_MIN}
        strength
        value={password}
        onChange={(event) => setPassword(event.target.value)}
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
      {refused ? (
        <Banner
          variant="error"
          icon={<WarningCircleIcon weight="fill" />}
          title={refused}
          action={
            taken ? (
              <Button size="sm" variant="secondary" onClick={() => onHave(taken)}>
                {t("signInInstead")}
              </Button>
            ) : undefined
          }
        />
      ) : null}
      <Button type="submit" variant="primary" size="lg" loading={busy} disabled={mismatch} className="w-full justify-center">
        {t("signUp")}
      </Button>
    </form>
  );
}

/** An account the reader already has: one press signs in and takes the board, however many it holds already. */
function HaveAccount({ typed, onSignedIn }: { typed: string; onSignedIn: () => void }) {
  const t = useTranslations("claim");
  const faultOf = useFault();
  const [login, setLogin] = useState(typed);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setRefused(null);
    try {
      await signIn(login, password);
      onSignedIn();
    } catch (fell) {
      const code = fell instanceof ApiError ? fell.code : "";
      setRefused(code in REFUSALS ? t(REFUSALS[code as keyof typeof REFUSALS]) : faultOf(fell));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-5">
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
      <PasswordField size="lg" label={t("password")} autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
      <Button type="submit" variant="primary" size="lg" loading={busy} className="w-full justify-center">
        {t("signIn")}
      </Button>
    </form>
  );
}

/** A signed-in reader: a USER takes the board in one press; staff are pointed to the board's page. */
function SignedIn({
  user,
  board,
  taking,
  refused,
  onTake,
}: {
  user: SessionUser;
  board: Board | undefined;
  taking: boolean;
  refused: string | null;
  onTake: () => void;
}) {
  const t = useTranslations("claim");
  const other = (
    <Button variant="ghost" size="lg" className="w-full justify-center" onClick={() => void signOut()}>
      {t("otherAccount")}
    </Button>
  );
  if (user.role !== "USER") {
    return (
      <div className="flex flex-col gap-4">
        <Banner variant="default" title={t("staffTitle")} description={t("staffNote")} />
        {board ? (
          <LinkButton href={`/devices/${board.deviceId}`} variant="primary" size="lg" className="w-full justify-center">
            {t("openBoard")}
          </LinkButton>
        ) : null}
        {other}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <p className="text-base text-kumo-subtle">{t("signedInAs", { name: user.name, who: reachOf(user) })}</p>
      {refused ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={refused} /> : null}
      <Button variant="primary" size="lg" loading={taking} disabled={!board} className="w-full justify-center" onClick={onTake}>
        {t("take")}
      </Button>
      {other}
    </div>
  );
}

function Claim() {
  const t = useTranslations("claim");
  const notify = useNotify();
  const faultOf = useFault();
  const router = useRouter();
  const session = useSession();
  const code = useSearchParams().get("code") ?? "";
  const wellFormed = CODE.test(code);
  const [dead, setDead] = useState<Dead | null>(wellFormed ? null : "invalid");
  const [door, setDoor] = useState<"new" | "have">("new");
  const [typed, setTyped] = useState("");
  const [taking, setTaking] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const look = useQuery({
    queryKey: ["claim", code],
    enabled: wellFormed,
    retry: false,
    staleTime: Infinity,
    queryFn: () => api<Board>("/claims/look", { method: "POST", json: { code } }),
  });
  const board = look.data;
  const lookDead = look.isError ? deadOf(look.error) : null;

  useEffect(() => {
    if (session.status === "unknown") {
      void reopenSession();
    }
  }, [session.status]);

  function claimed(deviceId: string) {
    notify.done(t("done", { name: board?.name ?? deviceId }));
    router.replace(`/devices/${deviceId}`);
  }

  async function take() {
    setTaking(true);
    setRefused(null);
    try {
      const done = await api<{ deviceId: string }>("/claims/take", { method: "POST", json: { code } });
      claimed(done.deviceId);
    } catch (fell) {
      const gone = deadOf(fell);
      if (gone) {
        setDead(gone);
        return;
      }
      const code = fell instanceof ApiError ? fell.code : "";
      setRefused(code in REFUSALS ? t(REFUSALS[code as keyof typeof REFUSALS]) : faultOf(fell));
    } finally {
      setTaking(false);
    }
  }

  const why = dead ?? lookDead;
  if (why) {
    return <DeadLink why={why} />;
  }

  return (
    <div className="flex flex-col gap-6">
      <Heading title={t("title")} lead={t("lead")} />
      {look.isError ? (
        <Banner
          variant="error"
          icon={<WarningCircleIcon weight="fill" />}
          title={faultOf(look.error)}
          action={
            <Button size="sm" variant="secondary" onClick={() => void look.refetch()}>
              {t("retry")}
            </Button>
          }
        />
      ) : (
        <BoardBox board={board} />
      )}
      {session.status === "unknown" ? (
        <div className="flex flex-col gap-3">
          <SkeletonLine minWidth={60} maxWidth={90} />
          <SkeletonLine minWidth={30} maxWidth={50} />
        </div>
      ) : session.status === "in" && session.user ? (
        <SignedIn user={session.user} board={board} taking={taking} refused={refused} onTake={() => void take()} />
      ) : (
        <div className="flex flex-col gap-5">
          <Tabs
            variant="segmented"
            value={door}
            onValueChange={(next) => setDoor(next === "have" ? "have" : "new")}
            tabs={[
              { value: "new", label: t("newAccount") },
              { value: "have", label: t("haveAccount") },
            ]}
          />
          {door === "new" ? (
            <NewAccount
              code={code}
              onClaimed={claimed}
              onDead={setDead}
              onHave={(login) => {
                setTyped(login);
                setDoor("have");
              }}
            />
          ) : (
            <HaveAccount typed={typed} onSignedIn={() => void take()} />
          )}
        </div>
      )}
    </div>
  );
}

/** A claim link opened on a phone: the board it gives, then an account to give it to (KEHOACH 10.6). */
export default function ClaimPage() {
  return (
    <Suspense>
      <Claim />
    </Suspense>
  );
}
