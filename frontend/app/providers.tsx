"use client";

import { KumoLocaleProvider, LinkProvider, Toasty, type LinkComponentProps } from "@cloudflare/kumo";
import { MutationCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { createContext, forwardRef, Suspense, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from "react";

import { toasts, useNotify } from "@/components/ui/notify";
import { Link } from "@/i18n/navigation";
import { whenAccountLeft } from "@/lib/auth";
import { followHistory, noteShown } from "@/lib/history";
import { ROLES, type Role } from "@/lib/nav";
import { followSystem } from "@/lib/theme";

const STALE_MS = 30_000;

const SidebarSeed = createContext(true);

/** The rail as the server read it from the cookie, so the first frame draws it where the reader left it. */
export function useSidebarSeed(): boolean {
  return useContext(SidebarSeed);
}

const RoleSeed = createContext<Role | null>(null);

/** The role this device held last, as the server read it from the cookie: what the waiting frame is laid out for. */
export function useRoleSeed(): Role | null {
  return useContext(RoleSeed);
}

let unhandled: (fell: unknown) => void = () => undefined;

function build(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { staleTime: STALE_MS, retry: 1, refetchOnWindowFocus: false } },
    // A mutation that says nothing on failure still gets a toast (KEHOACH 10.12).
    mutationCache: new MutationCache({
      onError: (fell, _vars, _ctx, mutation) => {
        if (!mutation.options.onError) {
          unhandled(fell);
        }
      },
    }),
  });
}

let held: QueryClient | undefined;

// One per browser session: under [locale], a client in state loses its cache.
function clientForSession(): QueryClient {
  if (typeof window === "undefined") {
    return build();
  }
  held ??= build();
  return held;
}

// Kumo renders its own links, some by `href` and some by `to`; both go through the locale router.
const RouterLink = forwardRef<HTMLAnchorElement, LinkComponentProps>(function RouterLink({ href, to, ...rest }, ref) {
  return <Link ref={ref} href={href ?? to ?? "/"} {...rest} />;
});

// The history guard needs the page on screen after every committed navigation, and Next's router for Back into a language.
function HistoryFollower() {
  const router = useRouter();
  const path = usePathname();
  const search = useSearchParams().toString();
  useEffect(() => followHistory((url) => router.replace(url)), [router]);
  useEffect(() => noteShown(), [path, search]);
  return null;
}

export function Providers({ children, sidebarOpen, roleSeed }: { children: ReactNode; sidebarOpen: boolean; roleSeed?: string }) {
  const [client] = useState(clientForSession);
  const common = useTranslations("common");
  const { failed } = useNotify();
  useEffect(() => {
    unhandled = failed;
  }, [failed]);

  useLayoutEffect(() => followSystem(), []);

  useEffect(() => whenAccountLeft(() => client.clear()), [client]);

  // The worker only shows pushes and opens pages, so nothing of it goes stale and every build registers it (KEHOACH 10.11).
  useEffect(() => {
    if (!("serviceWorker" in navigator)) {
      return;
    }
    const register = () => void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
    if (document.readyState === "complete") {
      register();
      return;
    }
    window.addEventListener("load", register);
    return () => window.removeEventListener("load", register);
  }, []);

  // A page put back from the back-forward cache returns with the memory it left with, token and reads included.
  useEffect(() => {
    const revisit = (event: PageTransitionEvent) => {
      if (event.persisted) {
        window.location.reload();
      }
    };
    window.addEventListener("pageshow", revisit);
    return () => window.removeEventListener("pageshow", revisit);
  }, []);

  return (
    <QueryClientProvider client={client}>
      <KumoLocaleProvider translations={{ layerDialog: { close: common("close"), cancel: common("cancel") } }}>
        <LinkProvider component={RouterLink}>
          <SidebarSeed.Provider value={sidebarOpen}>
            <RoleSeed.Provider value={ROLES.find((role) => role === roleSeed) ?? null}>
              <Suspense fallback={null}>
                <HistoryFollower />
              </Suspense>
              <Toasty toastManager={toasts}>{children}</Toasty>
            </RoleSeed.Provider>
          </SidebarSeed.Provider>
        </LinkProvider>
      </KumoLocaleProvider>
    </QueryClientProvider>
  );
}
