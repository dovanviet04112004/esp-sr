"use client";

import { LinkButton } from "@cloudflare/kumo";
import { UserCircleIcon } from "@phosphor-icons/react";
import { useTranslations } from "next-intl";

import { GlobalSearch } from "@/components/search/global-search";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { Link } from "@/i18n/navigation";
import { homeFor, type Role } from "@/lib/nav";
import { Breadcrumb } from "./breadcrumb";

// 58 px with its border plus the status bar an installed app draws under, as Sidebar.Header, so the lines meet.
const kBar =
  "sticky top-0 z-30 flex h-[calc(58px+env(safe-area-inset-top))] [view-transition-name:top-bar] items-center gap-2 border-b border-kumo-line bg-kumo-canvas px-4 pt-[env(safe-area-inset-top)]";
const kSearch = "min-w-0 flex-1 md:w-72 md:flex-none lg:w-80";

/** Kumo's product header: the trail at the left edge, search and the tools at the right; a phone gives the trail's place to search. */
export function TopBar({ role }: { role: Role }) {
  const t = useTranslations("nav");
  const app = useTranslations("app");
  return (
    <header className={kBar}>
      <Link
        href={homeFor(role)}
        aria-label={app("name")}
        className="shrink-0 rounded-md focus-visible:ring-2 focus-visible:ring-kumo-brand focus-visible:outline-none md:hidden"
      >
        <img src="/logo.svg" alt="" width={22} height={22} className="block" />
      </Link>
      <div className="hidden min-w-0 flex-1 md:flex">
        <Breadcrumb role={role} />
      </div>
      <div className={kSearch}>
        <GlobalSearch role={role} />
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <div className="max-md:hidden">
          <ThemeToggle compact />
        </div>
        <LinkButton href="/me" variant="ghost" shape="square" icon={UserCircleIcon} aria-label={t("me")} />
      </div>
    </header>
  );
}
