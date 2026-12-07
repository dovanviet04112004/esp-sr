"use client";

import { Sidebar as KumoSidebar } from "@cloudflare/kumo";
import { useTranslations } from "next-intl";
import { useEffect, useRef } from "react";

import { Link, usePathname } from "@/i18n/navigation";
import { entriesFor, entryOf, homeFor, type NavEntry, type Role } from "@/lib/nav";
import { useDeviceCounts, useReviewCount } from "@/lib/socket";

/** The brand mark on the axis Kumo centres the collapsed rail's icons on, open or shut. */
export const kRailLogo = "shrink-0 ms-1";

/** Keep a peeking rail open while the pointer leaves the window by its left edge, as a swipe along the screen's edge does:
 *  Kumo shuts the peek on every leave and opens it on every return, which makes the rail flicker. Leaving inward shuts it.
 */
function useEdgeKeepsPeek() {
  const rail = useRef<HTMLElement>(null);
  useEffect(() => {
    const aside = rail.current;
    if (!aside) return;
    // React reads leaves when mouseout bubbles to its root; stopped here on the way down, this one never arrives.
    const keep = (event: MouseEvent) => {
      if (event.relatedTarget === null && event.clientX <= 0) event.stopPropagation();
    };
    aside.addEventListener("mouseout", keep, true);
    return () => aside.removeEventListener("mouseout", keep, true);
  }, []);
  return rail;
}

/** The wide screen's navigation, Cloudflare's grouped rail (KEHOACH 10.12). */
export function Sidebar({ role }: { role: Role }) {
  const rail = useEdgeKeepsPeek();
  const t = useTranslations("nav");
  const app = useTranslations("app");
  const roleName = useTranslations("roles");
  const here = usePathname();
  const counts = useDeviceCounts();
  const groups = entriesFor(role, counts.data?.features ?? null);
  // A detail page belongs to the entry that owns it, so that entry stays lit.
  const current = entryOf(groups, here)?.href;
  const waiting = role === "USER" ? 0 : (counts.data?.pending ?? 0);
  const review = useReviewCount(role !== "USER").data ?? 0;
  const countOf = (entry: NavEntry) => (entry.badge === "pending" ? waiting : entry.badge === "review" ? review : 0);

  return (
    // The rail pins itself while the window scrolls; below md Kumo draws a sheet the tab bar replaces.
    <KumoSidebar ref={rail} className="max-md:hidden md:sticky md:top-0 md:z-40 md:h-svh md:self-start">
      <KumoSidebar.Header className="h-[calc(58px+env(safe-area-inset-top))] pt-[env(safe-area-inset-top)]">
        <Link
          href={homeFor(role)}
          aria-label={app("name")}
          className="flex min-w-0 flex-1 items-center rounded-md focus-visible:ring-2 focus-visible:ring-kumo-brand focus-visible:outline-none"
        >
          <img src="/logo.svg" alt="" width={24} height={24} className={kRailLogo} />
          <span className="min-w-0 ps-2 group-data-[state=collapsed]/sidebar:hidden">
            <span className="block truncate text-base font-semibold">{app("name")}</span>
            <span className="block truncate text-sm text-kumo-subtle">{roleName(role)}</span>
          </span>
        </Link>
      </KumoSidebar.Header>

      <KumoSidebar.Content>
        {groups.map((group) => (
          <KumoSidebar.Group key={group.key}>
            <KumoSidebar.GroupLabel>{t(group.key)}</KumoSidebar.GroupLabel>
            <KumoSidebar.Menu>
              {group.entries.map((entry) => (
                <KumoSidebar.MenuItem key={entry.href}>
                  <KumoSidebar.MenuButton
                    icon={entry.icon}
                    href={entry.href}
                    active={current === entry.href}
                    tooltip={t(entry.key)}
                  >
                    <span className="flex-1 truncate">{t(entry.key)}</span>
                    {countOf(entry) > 0 ? <KumoSidebar.MenuBadge className="tabular-nums">{countOf(entry)}</KumoSidebar.MenuBadge> : null}
                  </KumoSidebar.MenuButton>
                </KumoSidebar.MenuItem>
              ))}
            </KumoSidebar.Menu>
          </KumoSidebar.Group>
        ))}
      </KumoSidebar.Content>

      <KumoSidebar.Footer>
        <KumoSidebar.Trigger />
      </KumoSidebar.Footer>
    </KumoSidebar>
  );
}
