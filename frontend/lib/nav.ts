import type { Icon as IconType } from "@phosphor-icons/react";
import {
  BellIcon,
  CameraIcon,
  CpuIcon,
  CubeIcon,
  DatabaseIcon,
  FileAudioIcon,
  FlaskIcon,
  GearIcon,
  MicrophoneIcon,
  RocketLaunchIcon,
  SquaresFourIcon,
  TerminalWindowIcon,
  TextAaIcon,
  UserCircleIcon,
  UsersIcon,
} from "@phosphor-icons/react";

import type viMessages from "../messages/vi.json";
import type { Feature } from "./generated/features";

// A renamed message breaks the build here, not the sidebar.
export type NavKey = keyof (typeof viMessages)["nav"];

export const ROLES = ["ADMIN", "ENGINEER", "USER"] as const;
export type Role = (typeof ROLES)[number];

type SectionKey = "devices" | "journal" | "recording" | "language" | "data" | "training" | "system";

/** The features of the boards a viewer sees, or null while they load: an entry that needs one waits for them. */
export type Reach = readonly Feature[] | null;

export interface NavItem {
  href: string;
  key: NavKey;
  /** The tab bar's label, when the menu's is too long for a fifth of a phone. */
  short?: NavKey;
  icon: IconType;
  roles: readonly Role[];
  /** Sibling pages of one sidebar entry, joined by the section bar (KEHOACH 10.12). */
  section?: SectionKey;
  /** On a phone the top bar carries it, so the tab bar and its sheet leave it out. */
  topBar?: boolean;
  /** The count of work waiting behind this entry, shown on it (KEHOACH 10.12). */
  badge?: "pending" | "review";
  /** Shown only to somebody with a board that can do it (KEHOACH 10.6). */
  feature?: Feature;
}

interface NavGroup {
  key: NavKey;
  items: NavItem[];
}

interface Section {
  key: NavKey;
  icon: IconType;
  /** Its pages lead with large tiles of their own instead of the section bar (KEHOACH 10.12). */
  tiles?: boolean;
}

const SECTIONS: Record<SectionKey, Section> = {
  devices: { key: "devices", icon: CpuIcon },
  journal: { key: "captures", icon: CameraIcon },
  recording: { key: "record", icon: MicrophoneIcon, tiles: true },
  language: { key: "language", icon: TextAaIcon },
  data: { key: "data", icon: DatabaseIcon },
  training: { key: "training", icon: FlaskIcon },
  system: { key: "system", icon: GearIcon },
};

export interface NavEntry {
  href: string;
  key: NavKey;
  short: NavKey;
  icon: IconType;
  topBar: boolean;
  badge?: NavItem["badge"];
  members: NavItem[];
}

export interface EntryGroup {
  key: NavKey;
  entries: NavEntry[];
}

const EVERYONE = ROLES;
const STAFF: readonly Role[] = ["ADMIN", "ENGINEER"];
const OWNER: readonly Role[] = ["ADMIN"];

/** Entries by what somebody is doing, sibling pages as tabs of one entry (KEHOACH 10.12).
 *  Only pages that exist: each task adds its rows from the plan's table, so no link leads nowhere.
 */
const NAV: NavGroup[] = [
  {
    key: "groupToday",
    items: [{ href: "/overview", key: "overview", short: "overviewShort", icon: SquaresFourIcon, roles: EVERYONE }],
  },
  {
    key: "groupOps",
    items: [
      { href: "/devices", key: "devices", icon: CpuIcon, roles: EVERYONE, section: "devices", badge: "pending" },
      { href: "/devices/projects", key: "projects", icon: CubeIcon, roles: STAFF, section: "devices" },
      { href: "/journal", key: "journal", short: "captures", icon: CameraIcon, roles: EVERYONE, section: "journal", feature: "camera" },
      { href: "/captures", key: "capturesAll", icon: CameraIcon, roles: EVERYONE, section: "journal", feature: "camera" },
      { href: "/activities", key: "activities", icon: CameraIcon, roles: STAFF, section: "journal", feature: "camera" },
      { href: "/releases", key: "releases", icon: RocketLaunchIcon, roles: STAFF },
    ],
  },
  {
    key: "groupSamples",
    items: [
      { href: "/record", key: "recordWork", icon: MicrophoneIcon, roles: STAFF, section: "recording", badge: "review" },
      { href: "/samples/review", key: "samplesReview", icon: FileAudioIcon, roles: STAFF, section: "recording" },
      { href: "/samples", key: "samplesAll", icon: FileAudioIcon, roles: STAFF, section: "recording" },
      { href: "/speakers", key: "speakers", icon: UsersIcon, roles: STAFF, section: "recording" },
      { href: "/phrases", key: "phrases", icon: TextAaIcon, roles: STAFF, section: "language" },
      { href: "/command-sets", key: "commandSets", icon: TextAaIcon, roles: STAFF, section: "language" },
      { href: "/voices", key: "voices", icon: TextAaIcon, roles: STAFF, section: "language" },
    ],
  },
  {
    key: "groupModels",
    items: [
      { href: "/datasets", key: "datasets", icon: DatabaseIcon, roles: STAFF, section: "data" },
      { href: "/imports", key: "imports", icon: DatabaseIcon, roles: STAFF, section: "data" },
      { href: "/training", key: "training", icon: FlaskIcon, roles: STAFF, section: "training" },
      { href: "/jobs", key: "advanced", icon: TerminalWindowIcon, roles: STAFF, section: "training" },
    ],
  },
  {
    key: "groupAdmin",
    items: [
      { href: "/users", key: "users", icon: GearIcon, roles: OWNER, section: "system" },
      { href: "/audit", key: "audit", icon: GearIcon, roles: OWNER, section: "system" },
      { href: "/system", key: "health", icon: GearIcon, roles: OWNER, section: "system" },
    ],
  },
  {
    key: "groupMe",
    items: [
      { href: "/notifications", key: "notifications", icon: BellIcon, roles: EVERYONE, topBar: true },
      { href: "/me", key: "me", icon: UserCircleIcon, roles: EVERYONE, topBar: true },
    ],
  },
];

function reaches(item: NavItem, reach: Reach): boolean {
  return item.feature === undefined || (reach?.includes(item.feature) ?? false);
}

/** The pages one role may open with the boards it sees, grouped; an empty group is hidden, not greyed (KEHOACH 10.12). */
function navFor(role: Role, reach: Reach): NavGroup[] {
  return NAV.map((group) => ({ ...group, items: group.items.filter((item) => item.roles.includes(role) && reaches(item, reach)) }))
    .filter((group) => group.items.length > 0);
}

/** The sidebar's rows: a section collapses into its first page this role may open, so no page sits in both bars. */
export function entriesFor(role: Role, reach: Reach): EntryGroup[] {
  return navFor(role, reach).map((group) => {
    const entries: NavEntry[] = [];
    for (const item of group.items) {
      const held = item.section ? entries.find((entry) => entry.members[0]?.section === item.section) : undefined;
      if (held) {
        held.members.push(item);
        continue;
      }
      const section = item.section ? SECTIONS[item.section] : undefined;
      entries.push({
        href: item.href,
        key: section?.key ?? item.key,
        short: item.short ?? section?.key ?? item.key,
        icon: section?.icon ?? item.icon,
        topBar: item.topBar ?? false,
        badge: item.badge,
        members: [item],
      });
    }
    return { key: group.key, entries };
  });
}

const BY_DEPTH: NavItem[] = NAV.flatMap((group) => group.items).sort((a, b) => b.href.length - a.href.length);

/** The page a path belongs to: itself, or the page whose record it shows. */
export function ownerOf(path: string): NavItem | undefined {
  return BY_DEPTH.find((item) => path === item.href || path.startsWith(`${item.href}/`));
}

/** The sidebar entry a path lights up, from any tab of its section or any record under it. */
export function entryOf(groups: EntryGroup[], path: string): NavEntry | undefined {
  const owner = ownerOf(path);
  if (!owner) {
    return undefined;
  }
  return groups
    .flatMap((group) => group.entries)
    .find((entry) =>
      entry.members.some((member) => member.href === owner.href || (owner.section && member.section === owner.section)),
    );
}

/** The tabs of the section bar on this page; none on a record, nor in a section this role opens one page of. */
export function siblingsOf(role: Role, path: string, reach: Reach): NavItem[] {
  const owner = ownerOf(path);
  if (!owner?.section || owner.href !== path || SECTIONS[owner.section].tiles) {
    return [];
  }
  const members = navFor(role, reach)
    .flatMap((group) => group.items)
    .filter((item) => item.section === owner.section);
  return members.length > 1 ? members : [];
}

export interface Crumb {
  key: NavKey;
  href: string;
}

/** The entry, then the tab when the entry is a section, never a page this role cannot open. */
export function trailFor(role: Role, path: string, reach: Reach): Crumb[] {
  const owner = ownerOf(path);
  const entry = entryOf(entriesFor(role, reach), path);
  if (!owner || !entry) {
    return [];
  }
  const trail: Crumb[] = [{ key: entry.key, href: entry.href }];
  // A tab named as its entry, as Huấn luyện's first one, would only repeat the crumb before it.
  if (owner.section && entry.members.length > 1 && owner.key !== entry.key) {
    trail.push({ key: owner.key, href: owner.href });
  }
  return trail;
}

/** A record's page ends the trail on the record's own name. */
export function namesItself(path: string): boolean {
  const owner = ownerOf(path);
  return owner !== undefined && owner.href !== path;
}

/** Whether a role opens a page; an address no entry owns is open to none, as face attendance's allows (KEHOACH 10.12). */
export function allows(role: Role, path: string): boolean {
  const owner = ownerOf(path);
  return owner !== undefined && owner.roles.includes(role);
}

/** Every role opens on the overview. */
export function homeFor(_role: Role): string {
  return "/overview";
}

// At most five slots; a user's three are all their screens, the bell and the account menu hold the rest (KEHOACH 10.12).
const TABS: Record<Role, string[]> = {
  USER: ["/overview", "/devices", "/captures"],
  ENGINEER: ["/overview", "/record", "/devices", "/training"],
  ADMIN: ["/overview", "/devices", "/training", "/releases"],
};

export interface TabLayout {
  items: NavEntry[];
  /** Everything else, grouped as in the menu, behind the "More" slot. */
  rest: EntryGroup[];
}

// The phone bar never holds more (KEHOACH 10.12); roles that disagree on the count are drawn with this many.
const kTabSlots = 5;

export function tabsFor(role: Role, reach: Reach): TabLayout {
  const groups = entriesFor(role, reach).map((group) => ({ ...group, entries: group.entries.filter((entry) => !entry.topBar) }));
  const flat = groups.flatMap((group) => group.entries);
  const items = TABS[role].map((href) => flat.find((entry) => entry.href === href)).filter((e): e is NavEntry => !!e);
  const taken = new Set(items.map((entry) => entry.href));
  const rest = groups
    .map((group) => ({ key: group.key, entries: group.entries.filter((entry) => !taken.has(entry.href)) }))
    .filter((group) => group.entries.length > 0);
  return { items, rest };
}

function slotsOf({ items, rest }: TabLayout): number {
  return items.length + (rest.length > 0 ? 1 : 0);
}

export interface Frame {
  section: boolean;
  slots: number;
}

/** The parts of the frame that depend on the account, for the frame drawn while the session reopens: exact for the
 *  role this device held last, else what every role able to open the path shares, so it holds still; the boards'
 *  features are not known yet there, as in the frame's first draw (KEHOACH 10.12).
 */
export function frameAt(path: string, hint: Role | null): Frame {
  const seats = hint ? [hint] : ROLES.filter((role) => ownerOf(path)?.roles.includes(role));
  const slots = new Set(seats.map((role) => slotsOf(tabsFor(role, null))));
  return {
    section: seats.length > 0 && seats.every((role) => siblingsOf(role, path, null).length > 0),
    slots: slots.size === 1 ? ([...slots][0] ?? kTabSlots) : kTabSlots,
  };
}
