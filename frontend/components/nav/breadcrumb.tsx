"use client";

import { Breadcrumbs } from "@cloudflare/kumo";
import { HouseIcon } from "@phosphor-icons/react";
import { useTranslations } from "next-intl";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

import { usePathname } from "@/i18n/navigation";
import { homeFor, namesItself, trailFor, type Role } from "@/lib/nav";
import { useReach } from "@/lib/socket";

interface Named {
  path: string;
  title: string;
}

const NamedContext = createContext<{ named: Named | null; name: (named: Named) => void }>({
  named: null,
  name: () => {},
});

/** Holds the title a record's page reports, for the trail in the top bar. */
export function CrumbProvider({ children }: { children: ReactNode }) {
  const [named, name] = useState<Named | null>(null);
  return <NamedContext.Provider value={{ named, name }}>{children}</NamedContext.Provider>;
}

/** A record's page reports what it shows, so the trail can end on its own name (KEHOACH 10.12). */
export function useCrumb(title: string | undefined): void {
  const here = usePathname();
  const { name } = useContext(NamedContext);
  useEffect(() => {
    if (title) {
      name({ path: here, title });
    }
  }, [here, title, name]);
}

/** Entry, tab, then the record's name, read off lib/nav.ts so it never links a page this role cannot open. */
export function Breadcrumb({ role }: { role: Role }) {
  const t = useTranslations("nav");
  const here = usePathname();
  const { named } = useContext(NamedContext);
  const trail = trailFor(role, here, useReach());
  const home = homeFor(role);
  const record = namesItself(here);
  // A title held for another path belongs to the page just left.
  const title = record && named?.path === here ? named.title : null;

  if (here === home || trail.length === 0) {
    return (
      <Breadcrumbs size="sm">
        <Breadcrumbs.Current icon={<HouseIcon size={16} />}>{trail[0] ? t(trail[0].key) : t("home")}</Breadcrumbs.Current>
      </Breadcrumbs>
    );
  }

  const last = trail.length - 1;
  // Kumo reads its items off the direct children, so the trail is one flat list.
  const items = trail.flatMap((crumb, at) => [
    <Breadcrumbs.Separator key={`sep-${at}`} />,
    at === last && !record ? (
      <Breadcrumbs.Current key={`crumb-${at}`}>{t(crumb.key)}</Breadcrumbs.Current>
    ) : (
      <Breadcrumbs.Link key={`crumb-${at}`} href={crumb.href}>
        {t(crumb.key)}
      </Breadcrumbs.Link>
    ),
  ]);
  if (record) {
    items.push(
      <Breadcrumbs.Separator key="sep-title" />,
      <Breadcrumbs.Current key="title" loading={title === null}>
        {title}
      </Breadcrumbs.Current>,
    );
  }

  return (
    <Breadcrumbs size="sm">
      <Breadcrumbs.Link href={home} icon={<HouseIcon size={16} />}>
        {t("home")}
      </Breadcrumbs.Link>
      {items}
    </Breadcrumbs>
  );
}
