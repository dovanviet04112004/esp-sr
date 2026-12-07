"use client";

import { Sidebar as KumoSidebar } from "@cloudflare/kumo";
import { useTranslations } from "next-intl";
import { Suspense, useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";

import { useRoleSeed, useSidebarSeed } from "@/app/providers";
import { CrumbProvider } from "@/components/nav/breadcrumb";
import { SectionBar, SectionBarLoading } from "@/components/nav/section-bar";
import { kRailLogo, Sidebar } from "@/components/nav/sidebar";
import { TabBar, TabBarLoading } from "@/components/nav/tab-bar";
import { TopBar, TopBarLoading } from "@/components/nav/top-bar";
import { PageFoot } from "@/components/ui/bottom-bar";
import { SkeletonLine } from "@/components/ui/skeleton";
import { usePathname, useRouter } from "@/i18n/navigation";
import { reopenSession, useSession } from "@/lib/auth";
import { useLiveFeed, useReach } from "@/lib/socket";
import { allows, entriesFor, entryOf, frameAt, homeFor, type Role } from "@/lib/nav";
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

const RAIL_GROUPS = [
  ["w-28", "w-40", "w-24"],
  ["w-24", "w-36", "w-32"],
];

/** Kumo's Sidebar.Loading drawn with our SkeletonLine, whose widths hold between server and browser. */
function RailLoading({ label }: { label: string }) {
  return (
    <div data-sidebar="loading" role="status" aria-label={label} className="flex min-h-0 w-full flex-1 flex-col gap-4 px-2 py-3">
      {RAIL_GROUPS.map((widths, group) => (
        <div key={group} className="flex flex-col gap-0.5">
          <SkeletonLine className="mb-1 ml-2 h-2 w-16 rounded-full group-data-[state=collapsed]/sidebar:hidden" />
          {widths.map((width, item) => (
            <div
              key={item}
              className="flex min-h-8.5 items-center gap-3 rounded-lg px-3 group-data-[state=collapsed]/sidebar:justify-center group-data-[state=collapsed]/sidebar:px-0"
            >
              <SkeletonLine className="size-4.5 shrink-0 rounded-md" />
              <SkeletonLine className={`h-2.5 rounded-full group-data-[state=collapsed]/sidebar:hidden ${width}`} />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

/** The frame as it will be, drawn in skeleton while the refresh cookie buys a session back.
 *  CSS picks phone or desk: the server paints it without knowing the width (KEHOACH 10.12).
 */
function Opening() {
  const t = useTranslations("nav");
  const app = useTranslations("app");
  const here = usePathname();
  const rail = useRail();
  const frame = frameAt(here, useRoleSeed());
  return (
    <KumoSidebar.Provider className={kFrame} peekable {...rail}>
      <KumoSidebar className="max-md:hidden md:sticky md:top-0 md:z-40 md:h-svh md:self-start">
        <KumoSidebar.Header className="h-[calc(58px+env(safe-area-inset-top))] pt-[env(safe-area-inset-top)]">
          <img src="/logo.svg" alt="" width={24} height={24} fetchPriority="high" className={kRailLogo} />
          <p className="m-0 min-w-0 truncate ps-2 text-base font-semibold group-data-[state=collapsed]/sidebar:hidden">{app("name")}</p>
        </KumoSidebar.Header>
        <KumoSidebar.Content>
          <RailLoading label={t("opening")} />
        </KumoSidebar.Content>
      </KumoSidebar>
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBarLoading />
        {frame.section ? <SectionBarLoading /> : null}
        <main aria-busy aria-label={t("opening")} className="flex-1">
          <div className={kBlock}>
            <div className="flex flex-col gap-3">
              <SkeletonLine minWidth={25} maxWidth={40} blockHeight={28} />
              <SkeletonLine minWidth={40} maxWidth={60} />
            </div>
            <div className="mt-8 flex flex-col gap-4 rounded-lg bg-kumo-base p-4 ring ring-kumo-line">
              {Array.from({ length: 6 }, (_, at) => (
                <SkeletonLine key={at} minWidth={50} maxWidth={100} />
              ))}
            </div>
          </div>
        </main>
      </div>
      <TabBarLoading slots={frame.slots} />
    </KumoSidebar.Provider>
  );
}

function Frame({ children, role }: { children: ReactNode; role: Role }) {
  const t = useTranslations("nav");
  const app = useTranslations("app");
  const here = usePathname();
  const rail = useRail();
  useLiveFeed();
  const owner = entryOf(entriesFor(role, useReach()), here);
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

// A load tries the refresh cookie once; no session sends the reader to the sign-in door (KEHOACH 10.14).
function SignedIn({ children }: { children: ReactNode }) {
  const session = useSession();
  const router = useRouter();
  const here = usePathname();
  const role = session.user?.role ?? null;
  // A typed or stale address of a page this role does not open goes home rather than to a page of refusals.
  const barred = role !== null && !allows(role, here);
  useEffect(() => {
    if (session.status === "unknown") {
      void reopenSession();
    } else if (session.status === "out") {
      router.replace("/login");
    } else if (barred && role) {
      router.replace(homeFor(role));
    }
  }, [session.status, router, barred, role]);
  if (session.status === "out") {
    return <div className="min-h-svh bg-kumo-canvas" />;
  }
  if (!session.user || barred) {
    return <Opening />;
  }
  // Keyed by account: every read and record name mount again on the cache an account change emptied.
  return (
    <CrumbProvider key={session.user.id}>
      <Frame role={session.user.role}>{children}</Frame>
    </CrumbProvider>
  );
}

export default function DashboardLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={<div className="min-h-svh bg-kumo-canvas" />}>
      <SignedIn>{children}</SignedIn>
    </Suspense>
  );
}
