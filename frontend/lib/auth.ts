import { useSyncExternalStore } from "react";

import { env } from "./env";
import type { Role } from "./nav";

export interface SessionUser {
  id: string;
  email: string;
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
  publish({ status: "in", accessToken: view.accessToken, user: view.user });
}

export function dropSession(): void {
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

/** Trade the refresh cookie for a session; callers racing here share one request. */
export function reopenSession(): Promise<string | null> {
  renewing ??= renew().finally(() => {
    renewing = null;
  });
  return renewing;
}

/** Sign this browser out; the api clears the cookie, and the session ends here whatever the network says. */
export async function signOut(): Promise<void> {
  const token = current.accessToken;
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
