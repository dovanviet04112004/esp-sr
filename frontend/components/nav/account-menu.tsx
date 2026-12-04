"use client";

import { Button, DropdownMenu } from "@cloudflare/kumo";
import { GearIcon, KeyIcon, MonitorIcon, MoonIcon, SignOutIcon, SunIcon, UserCircleIcon } from "@phosphor-icons/react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";

import { Link, useRouter } from "@/i18n/navigation";
import { signOut, useSession } from "@/lib/auth";
import { reachOf } from "@/lib/format";
import { foldIntoSignIn } from "@/lib/history";
import { applyTheme, asTheme, readTheme, THEMES, type Theme } from "@/lib/theme";

const THEME_ICON = { system: MonitorIcon, light: SunIcon, dark: MoonIcon } as const;
const THEME_KEY = { system: "themeSystem", light: "themeLight", dark: "themeDark" } as const;

/** Sign this browser out and fold the tab's history into the door, so Back leaves the site (KEHOACH 10.12). */
export function useSignOut(): { start: () => void; leaving: boolean } {
  const router = useRouter();
  const [leaving, setLeaving] = useState(false);
  return {
    leaving,
    start: () => {
      setLeaving(true);
      void signOut().finally(() => void foldIntoSignIn().then(() => router.replace("/login")));
    },
  };
}

/** Account actions sit two deliberate clicks away, never beside the daily ones (KEHOACH 10.12). */
export function AccountMenu() {
  const t = useTranslations("nav");
  const s = useTranslations("settings");
  const roleName = useTranslations("roles");
  const { user } = useSession();
  const out = useSignOut();
  const [theme, setTheme] = useState<Theme>("system");

  // The server has no cookie jar to read, so the stored choice lands after mount.
  useEffect(() => setTheme(readTheme()), []);

  return (
    <DropdownMenu>
      <DropdownMenu.Trigger render={<Button variant="ghost" shape="square" icon={UserCircleIcon} aria-label={t("account")} />} />
      <DropdownMenu.Content align="end" className="w-64 max-w-[calc(100vw-2rem)]">
        <DropdownMenu.Group>
          <DropdownMenu.Label className="flex min-w-0 flex-col gap-0.5">
            {user ? <span className="truncate font-medium text-kumo-default">{user.name}</span> : null}
            {user ? <span className="truncate text-kumo-subtle">{reachOf(user)}</span> : null}
            <span className="truncate text-kumo-subtle">{user ? roleName(user.role) : t("account")}</span>
          </DropdownMenu.Label>
          <DropdownMenu.Separator />
          <DropdownMenu.LinkItem icon={GearIcon} closeOnClick render={<Link href="/me" />}>
            {t("settings")}
          </DropdownMenu.LinkItem>
          <DropdownMenu.LinkItem icon={KeyIcon} closeOnClick render={<Link href="/change-password" />}>
            {t("changePassword")}
          </DropdownMenu.LinkItem>
        </DropdownMenu.Group>
        <DropdownMenu.Separator />
        <DropdownMenu.RadioGroup
          value={theme}
          onValueChange={(next: string) => {
            const picked = asTheme(next);
            setTheme(picked);
            applyTheme(picked);
          }}
        >
          <DropdownMenu.Label className="text-sm font-medium text-kumo-subtle">{s("themeTitle")}</DropdownMenu.Label>
          {THEMES.map((one) => (
            <DropdownMenu.RadioItem key={one} value={one} icon={THEME_ICON[one]}>
              {s(THEME_KEY[one])}
              <DropdownMenu.RadioItemIndicator />
            </DropdownMenu.RadioItem>
          ))}
        </DropdownMenu.RadioGroup>
        <DropdownMenu.Separator />
        <DropdownMenu.Item icon={SignOutIcon} variant="danger" disabled={out.leaving} onClick={out.start}>
          {out.leaving ? t("signingOut") : t("signOut")}
        </DropdownMenu.Item>
      </DropdownMenu.Content>
    </DropdownMenu>
  );
}
