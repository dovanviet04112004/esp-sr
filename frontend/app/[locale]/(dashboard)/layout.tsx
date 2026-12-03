"use client";

import { Sidebar as KumoSidebar } from "@cloudflare/kumo";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Suspense, useCallback, useState, useSyncExternalStore, type ReactNode } from "react";

import { useSidebarSeed } from "@/app/providers";
import { CrumbProvider } from "@/components/nav/breadcrumb";
import { SectionBar } from "@/components/nav/section-bar";
import { Sidebar } from "@/components/nav/sidebar";
import { TabBar } from "@/components/nav/tab-bar";
import { TopBar } from "@/components/nav/top-bar";
import { PageFoot } from "@/components/ui/bottom-bar";
import { usePathname } from "@/i18n/navigation";
import { entriesFor, entryOf, ROLES, type Role } from "@/lib/nav";
import { rememberSidebar } from "@/lib/theme";

const kFrame = "bg-kumo-canvas [--sidebar-bg:var(--color-kumo-canvas)]";
const kBlock = "mx-auto w-full max-w-(--width-shell) px-6 pt-6 pb-24 md:px-8 md:py-8 lg:px-10 lg:py-9";
// Kumo's own breakpoint: below it the rail is a sheet, which the tab bar replaces (KEHOACH 10.12).
const kDesk = "(min-width: 48rem)";

interface Rail {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function listenDesk(again: () => void): () => void {
  const query = window.matchMedia(kDesk);
  query.addEventListener("change", again);
  return () => query.removeEventListener("change", again);
}

/** Collapsed or open as the reader left it, the cookie carrying it across reloads. */
function useRail(): Rail {
  const seed = useSidebarSeed();
  const [open, setOpen] = useState(seed);
  const desk = useSyncExternalStore(listenDesk, () => window.matchMedia(kDesk).matches, () => true);
  const onOpenChange = useCallback(
    (next: boolean) => {
      if (desk) {
        setOpen(next);
        rememberSidebar(next);
      }
    },
    [desk],
  );
  return { open: desk && open, onOpenChange };
}

// No session yet and no data behind any page: ?as= previews a role's frame, the admin's by default.
function usePreviewRole(): Role {
  const asked = useSearchParams().get("as");
  return ROLES.includes(asked as Role) ? (asked as Role) : "ADMIN";
}

function Frame({ children }: { children: ReactNode }) {
  const t = useTranslations("nav");
  const app = useTranslations("app");
  const here = usePathname();
  const rail = useRail();
  const role = usePreviewRole();
  const owner = entryOf(entriesFor(role), here);
  const tab = owner ? `${t(owner.key)} · ${app("name")}` : app("name");

  return (
    // Kumo's chrome is one colour with the page; cards and tables are the lifted surface.
    <KumoSidebar.Provider className={kFrame} peekable {...rail}>
      <title>{tab}</title>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:start-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-kumo-brand focus:px-4 focus:py-2 focus:text-base focus:text-white"
      >
        {t("skip")}
      </a>
      <Sidebar role={role} />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar role={role} />
        <SectionBar role={role} />
        <PageFoot>
          <main id="main" className="flex-1">
            <div className={kBlock}>{children}</div>
          </main>
        </PageFoot>
      </div>
      <TabBar role={role} />
    </KumoSidebar.Provider>
  );
}

export default function DashboardLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={<div className="min-h-svh bg-kumo-canvas" />}>
      <CrumbProvider>
        <Frame>{children}</Frame>
      </CrumbProvider>
    </Suspense>
  );
}
