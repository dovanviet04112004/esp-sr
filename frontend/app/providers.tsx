"use client";

import { KumoLocaleProvider, LinkProvider, type LinkComponentProps } from "@cloudflare/kumo";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { createContext, forwardRef, Suspense, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from "react";

import { Link } from "@/i18n/navigation";
import { followHistory, noteShown } from "@/lib/history";
import { followSystem } from "@/lib/theme";

const STALE_MS = 30_000;

const SidebarSeed = createContext(true);

/** The rail as the server read it from the cookie, so the first frame draws it where the reader left it. */
export function useSidebarSeed(): boolean {
  return useContext(SidebarSeed);
}

function build(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { staleTime: STALE_MS, retry: 1, refetchOnWindowFocus: false } } });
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

export function Providers({ children, sidebarOpen }: { children: ReactNode; sidebarOpen: boolean }) {
  const [client] = useState(clientForSession);
  const common = useTranslations("common");

  useLayoutEffect(() => followSystem(), []);

  return (
    <QueryClientProvider client={client}>
      <KumoLocaleProvider translations={{ layerDialog: { close: common("close"), cancel: common("cancel") } }}>
        <LinkProvider component={RouterLink}>
          <SidebarSeed.Provider value={sidebarOpen}>
            <Suspense fallback={null}>
              <HistoryFollower />
            </Suspense>
            {children}
          </SidebarSeed.Provider>
        </LinkProvider>
      </KumoLocaleProvider>
    </QueryClientProvider>
  );
}
