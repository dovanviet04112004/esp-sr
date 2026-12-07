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

const UNKNOWN: Session = { status: "unknown", accessToken: null, user: null };
let current: Session = UNKNOWN;
const listeners = new Set<() => void>();
const forgetters = new Set<() => void>();

const kAccountChannel = "sr-account";
const otherTabs = typeof window === "undefined" || typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(kAccountChannel);

function accountOf(session: Session): string | null {
  return session.user?.id ?? null;
}

function publish(next: Session, announce: boolean): void {
  const was = accountOf(current);
  current = next;
  const now = accountOf(next);
  if (was !== null && was !== now) {
    for (const forget of forgetters) {
      forget();
    }
  }
  if (announce && was !== now) {
    otherTabs?.postMessage(now);
  }
  for (const listener of listeners) {
    listener();
  }
}

/** Run forget whenever this tab stops holding an account: a sign-out, or another account taking the browser; returns the unsubscribe. */
export function whenAccountLeft(forget: () => void): () => void {
  forgetters.add(forget);
  return () => forgetters.delete(forget);
}

// A tab still showing an account the browser no longer holds drops it; the frame then reopens what the cookie holds.
otherTabs?.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
  if ((typeof data === "string" || data === null) && current.status === "in" && accountOf(current) !== data) {
    publish(UNKNOWN, false);
  }
});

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

function hold(view: SessionView, announce: boolean): void {
  rememberRole(view.user.role);
  publish({ status: "in", accessToken: view.accessToken, user: view.user }, announce);
}

function drop(announce: boolean): void {
  rememberRole(null);
  publish({ status: "out", accessToken: null, user: null }, announce);
}

/** Hold the session a sign-in, a sign-up or an own edit returned; the other tabs hear when the account is a new one. */
export function holdSession(view: SessionView): void {
  hold(view, true);
}

/** End the session here; the browser's other tabs drop theirs and reopen whatever the cookie still holds. */
export function dropSession(): void {
  drop(true);
}

let renewing: Promise<string | null> | null = null;

async function renew(): Promise<string | null> {
  try {
    const res = await fetch(`${env.NEXT_PUBLIC_API_URL}/auth/refresh`, { method: "POST", credentials: "include" });
    if (res.status === 200) {
      const view = (await res.json()) as SessionView;
      hold(view, false);
      return view.accessToken;
    }
  } catch {
    // A lost network reads as signed out: a stale "in" would leave the frame waiting on a token that never comes.
  }
  drop(false);
  return null;
}

function whenShown(): Promise<void> {
  if (document.visibilityState !== "hidden") {
    return Promise.resolve();
  }
  return new Promise((shown) => {
    const look = () => {
      if (document.visibilityState !== "hidden") {
        document.removeEventListener("visibilitychange", look);
        shown();
      }
    };
    document.addEventListener("visibilitychange", look);
  });
}

async function reopen(): Promise<string | null> {
  // Tabs trading one refresh cookie at once replay it and close the session (KEHOACH 10.14): only a shown tab trades.
  await whenShown();
  if (signedOutHere()) {
    drop(false);
    return null;
  }
  return renew();
}

/** Trade the refresh cookie for a session once the tab is shown; callers racing here share one request; never after a sign-out on purpose. */
export function reopenSession(): Promise<string | null> {
  renewing ??= reopen().finally(() => {
    renewing = null;
  });
  return renewing;
}

/** This browser's push subscription, if it holds one; never waits on a worker that is not registered. */
export async function pushHere(): Promise<PushSubscription | null> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    return null;
  }
  const worker = await navigator.serviceWorker.getRegistration().catch(() => undefined);
  return (await worker?.pushManager?.getSubscription().catch(() => null)) ?? null;
}

/** Sign this browser out with its push subscription; the api clears the cookie, and the session ends here whatever the
 *  network says. */
export async function signOut(): Promise<void> {
  const token = current.accessToken;
  // First, so a renewal racing the logout cannot reopen the session with the old cookie.
  markSignedOut();
  const device = await pushHere();
  try {
    await fetch(`${env.NEXT_PUBLIC_API_URL}/auth/logout`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(device ? { pushEndpoint: device.endpoint } : {}),
    });
  } finally {
    // A shared device must not keep showing this account's notices (KEHOACH 10.11).
    await device?.unsubscribe().catch(() => false);
    dropSession();
  }
}
