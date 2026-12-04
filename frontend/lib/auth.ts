import { useSyncExternalStore } from "react";

import { env } from "./env";
import type { Role } from "./nav";
import { kYearSeconds, rememberRole } from "./theme";

const SIGNED_COOKIE = "sr_signed";

/** The pages a signed-out reader may stand on; Back onto any other stays put (KEHOACH 10.12). */
export const SIGNED_OUT_PAGES: ReadonlySet<string> = new Set(["login", "change-password", "claim"]);

type Mark = "in" | "out";

function readMark(): Mark | null {
  const hit = document.cookie.split("; ").find((one) => one.startsWith(`${SIGNED_COOKIE}=`));
  const raw = hit?.slice(SIGNED_COOKIE.length + 1);
  return raw === "in" || raw === "out" ? raw : null;
}

function writeMark(mark: Mark): void {
  document.cookie = `${SIGNED_COOKIE}=${mark}; path=/; max-age=${kYearSeconds}; samesite=lax`;
}

/** Whether this browser signed out on purpose: nothing renews from a leftover cookie until a password sign-in. */
export function signedOutHere(): boolean {
  return typeof document !== "undefined" && readMark() === "out";
}

export function markSignedIn(): void {
  writeMark("in");
}

export function markSignedOut(): void {
  writeMark("out");
}

export interface SessionUser {
  id: string;
  email: string | null;
  phone: string | null;
  provinceCode: string | null;
  wardCode: string | null;
  addressLine: string | null;
  /** Named by the api from the codes, line first. */
  address: string | null;
  name: string;
  role: Role;
}

interface SessionView {
  accessToken: string;
  user: SessionUser;
}

/** unknown until the refresh cookie has been tried once after a load. */
export interface Session {
  status: "unknown" | "in" | "out";
  accessToken: string | null;
  user: SessionUser | null;
}

let current: Session = { status: "unknown", accessToken: null, user: null };
const listeners = new Set<() => void>();

function publish(next: Session): void {
  current = next;
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The access token lives here only, never in storage, so a script on the page cannot carry it off (KEHOACH 10.14). */
export function useSession(): Session {
  return useSyncExternalStore(subscribe, () => current, () => current);
}

export function sessionNow(): Session {
  return current;
}

export function holdSession(view: SessionView): void {
  rememberRole(view.user.role);
  publish({ status: "in", accessToken: view.accessToken, user: view.user });
}

export function dropSession(): void {
  rememberRole(null);
  publish({ status: "out", accessToken: null, user: null });
}

let renewing: Promise<string | null> | null = null;

async function renew(): Promise<string | null> {
  try {
    const res = await fetch(`${env.NEXT_PUBLIC_API_URL}/auth/refresh`, { method: "POST", credentials: "include" });
    if (res.status === 200) {
      const view = (await res.json()) as SessionView;
      holdSession(view);
      return view.accessToken;
    }
  } catch {
    // A lost network reads as signed out: a stale "in" would leave the frame waiting on a token that never comes.
  }
  dropSession();
  return null;
}

/** Trade the refresh cookie for a session; callers racing here share one request; never after a sign-out on purpose. */
export function reopenSession(): Promise<string | null> {
  if (signedOutHere()) {
    dropSession();
    return Promise.resolve(null);
  }
  renewing ??= renew().finally(() => {
    renewing = null;
  });
  return renewing;
}

/** Sign this browser out; the api clears the cookie, and the session ends here whatever the network says. */
export async function signOut(): Promise<void> {
  const token = current.accessToken;
  // First, so a renewal racing the logout cannot reopen the session with the old cookie.
  markSignedOut();
  try {
    await fetch(`${env.NEXT_PUBLIC_API_URL}/auth/logout`, {
      method: "POST",
      credentials: "include",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
  } finally {
    dropSession();
  }
}
