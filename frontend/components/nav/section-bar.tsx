"use client";

import { Tabs } from "@cloudflare/kumo";
import { useTranslations } from "next-intl";

import { SkeletonLine } from "@/components/ui/skeleton";
import { Link, usePathname } from "@/i18n/navigation";
import { siblingsOf, type Role } from "@/lib/nav";
import { useReach } from "@/lib/socket";

const kBar = "flex h-[58px] items-center overflow-x-auto border-b border-kumo-line bg-kumo-canvas px-4";

export function SectionBarLoading() {
  return (
    <div inert className={kBar}>
      <SkeletonLine className="h-9 w-56 rounded-lg" />
    </div>
  );
}

/** The sibling pages of one sidebar entry, as Cloudflare joins its section tabs (KEHOACH 10.12). */
export function SectionBar({ role }: { role: Role }) {
  const t = useTranslations("nav");
  const here = usePathname();
  const siblings = siblingsOf(role, here, useReach());

  if (siblings.length === 0) {
    return null;
  }

  return (
    <nav aria-label={t("sections")} className={kBar}>
      <Tabs
        variant="segmented"
        value={here}
        tabs={siblings.map((item) => ({
          value: item.href,
          label: t(item.key),
          nativeButton: false,
          render: (props) => <Link {...props} href={item.href} />,
        }))}
      />
    </nav>
  );
}
