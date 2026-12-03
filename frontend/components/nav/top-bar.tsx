"use client";

import { LinkButton } from "@cloudflare/kumo";
import { UserCircleIcon } from "@phosphor-icons/react";
import { useTranslations } from "next-intl";

import { ThemeToggle } from "@/components/ui/theme-toggle";
import { Link } from "@/i18n/navigation";
import { homeFor, type Role } from "@/lib/nav";

// 58 px with its border plus the status bar an installed app draws under, as Sidebar.Header, so the lines meet.
const kBar =
  "sticky top-0 z-30 flex h-[calc(58px+env(safe-area-inset-top))] [view-transition-name:top-bar] items-center gap-2 border-b border-kumo-line bg-kumo-canvas px-4 pt-[env(safe-area-inset-top)]";

/** Kumo's product header: the brand on a phone at the left, the tools at the right. */
export function TopBar({ role }: { role: Role }) {
  const t = useTranslations("nav");
  const app = useTranslations("app");
  return (
    <header className={kBar}>
      <Link
        href={homeFor(role)}
        aria-label={app("name")}
        className="flex shrink-0 items-center gap-2 rounded-md focus-visible:ring-2 focus-visible:ring-kumo-brand focus-visible:outline-none md:hidden"
      >
        <img src="/logo.svg" alt="" width={22} height={22} className="block" />
        <span className="text-base font-semibold">{app("name")}</span>
      </Link>
      <div className="min-w-0 flex-1" />
      <div className="flex shrink-0 items-center gap-1">
        <div className="max-md:hidden">
          <ThemeToggle compact />
        </div>
        <LinkButton href="/me" variant="ghost" shape="square" icon={UserCircleIcon} aria-label={t("me")} />
      </div>
    </header>
  );
}
