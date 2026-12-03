import type { Icon as IconType } from "@phosphor-icons/react";
import {
  BellRingingIcon,
  CpuIcon,
  DatabaseIcon,
  FileAudioIcon,
  FlaskIcon,
  GearIcon,
  ListChecksIcon,
  MicrophoneIcon,
  PackageIcon,
  RocketLaunchIcon,
  ScrollIcon,
  SquaresFourIcon,
  TextAaIcon,
  UserCircleIcon,
  UserSoundIcon,
  UsersIcon,
} from "@phosphor-icons/react";

import type viMessages from "../messages/vi.json";

// A renamed message breaks the build here, not the sidebar.
type NavKey = keyof (typeof viMessages)["nav"];

export const ROLES = ["ADMIN", "ENGINEER", "OPERATOR", "USER"] as const;
export type Role = (typeof ROLES)[number];

interface NavItem {
  href: string;
  key: NavKey;
  /** The tab bar's label, when the menu's is too long for a fifth of a phone. */
  short?: NavKey;
  icon: IconType;
  roles: readonly Role[];
}

interface NavGroup {
  key: NavKey;
  items: NavItem[];
}

export interface NavEntry {
  href: string;
  key: NavKey;
  short: NavKey;
  icon: IconType;
}

export interface EntryGroup {
  key: NavKey;
  entries: NavEntry[];
}

const EVERYONE = ROLES;
const STAFF: readonly Role[] = ["ADMIN", "ENGINEER", "OPERATOR"];
const DATA: readonly Role[] = ["ADMIN", "ENGINEER"];
const SHIPPING: readonly Role[] = ["ADMIN", "ENGINEER", "OPERATOR"];
const OWNER: readonly Role[] = ["ADMIN"];

/** Screens grouped by what somebody is doing (KEHOACH 10.12). */
const NAV: NavGroup[] = [
  {
    key: "groupToday",
    items: [{ href: "/overview", key: "overview", short: "overviewShort", icon: SquaresFourIcon, roles: EVERYONE }],
  },
  {
    key: "groupDevices",
    items: [{ href: "/devices", key: "devices", icon: CpuIcon, roles: EVERYONE }],
  },
  {
    key: "groupSamples",
    items: [
      { href: "/record", key: "record", short: "recordShort", icon: MicrophoneIcon, roles: EVERYONE },
      { href: "/samples", key: "samples", icon: FileAudioIcon, roles: DATA },
      { href: "/phrases", key: "phrases", icon: TextAaIcon, roles: DATA },
      { href: "/command-sets", key: "commandSets", short: "commandSetsShort", icon: ListChecksIcon, roles: STAFF },
      { href: "/speakers", key: "speakers", icon: UserSoundIcon, roles: DATA },
    ],
  },
  {
    key: "groupTraining",
    items: [
      { href: "/datasets", key: "datasets", icon: DatabaseIcon, roles: DATA },
      { href: "/jobs", key: "jobs", short: "jobsShort", icon: FlaskIcon, roles: DATA },
      { href: "/models", key: "models", icon: PackageIcon, roles: DATA },
    ],
  },
  {
    key: "groupShipping",
    items: [{ href: "/releases", key: "releases", icon: RocketLaunchIcon, roles: SHIPPING }],
  },
  {
    key: "groupReminders",
    items: [{ href: "/rules", key: "rules", short: "rulesShort", icon: BellRingingIcon, roles: EVERYONE }],
  },
  {
    key: "groupSystem",
    items: [
      { href: "/users", key: "users", icon: UsersIcon, roles: OWNER },
      { href: "/audit", key: "audit", icon: ScrollIcon, roles: OWNER },
      { href: "/system", key: "system", icon: GearIcon, roles: OWNER },
    ],
  },
  {
    key: "groupMe",
    items: [{ href: "/me", key: "me", icon: UserCircleIcon, roles: EVERYONE }],
  },
];

/** The menu one role sees, empty groups left out. */
export function entriesFor(role: Role): EntryGroup[] {
  return NAV.map((group) => ({
    key: group.key,
    entries: group.items
      .filter((item) => item.roles.includes(role))
      .map(({ href, key, short, icon }) => ({ href, key, short: short ?? key, icon })),
  })).filter((group) => group.entries.length > 0);
}

/** The entry a path belongs to: itself, or the entry whose page it lies under. */
export function entryOf(groups: EntryGroup[], path: string): NavEntry | undefined {
  return groups
    .flatMap((group) => group.entries)
    .filter((entry) => path === entry.href || path.startsWith(`${entry.href}/`))
    .sort((a, b) => b.href.length - a.href.length)[0];
}

/** Every role opens on the overview. */
export function homeFor(_role: Role): string {
  return "/overview";
}

// At most five slots, and a user's five are their own questions (KEHOACH 10.12): staff trade the fifth for "More".
const TABS: Record<Role, string[]> = {
  USER: ["/overview", "/record", "/devices", "/rules", "/me"],
  OPERATOR: ["/overview", "/devices", "/releases", "/rules"],
  ENGINEER: ["/overview", "/samples", "/jobs", "/models"],
  ADMIN: ["/overview", "/devices", "/jobs", "/releases"],
};

export interface TabLayout {
  items: NavEntry[];
  /** Everything else, grouped as in the menu, behind the "More" slot. */
  rest: EntryGroup[];
}

export function tabsFor(role: Role): TabLayout {
  const groups = entriesFor(role);
  const flat = groups.flatMap((group) => group.entries);
  const items = TABS[role].map((href) => flat.find((entry) => entry.href === href)).filter((e): e is NavEntry => !!e);
  const taken = new Set(items.map((entry) => entry.href));
  const rest = groups
    .map((group) => ({ key: group.key, entries: group.entries.filter((entry) => !taken.has(entry.href)) }))
    .filter((group) => group.entries.length > 0);
  return { items, rest };
}
