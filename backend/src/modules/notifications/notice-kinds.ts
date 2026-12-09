import type { NoticeChannel, NoticeKind, NoticeLevel, Role } from "@prisma/client";

/** The group a kind shows under in the bell's filter and in Settings; read off this table, never stored (KEHOACH 10.11). */
export type NoticeCategory = "BOARDS" | "RECORDING" | "TRAINING" | "SYSTEM";

export const NOTICE_CATEGORIES: readonly NoticeCategory[] = ["BOARDS", "RECORDING", "TRAINING", "SYSTEM"];

export type FactType = "number" | "boolean" | "string" | "time";

/** Who a kind reaches: some roles, the USER who owns the board it is about, and the person who started its job. */
export interface Receivers {
  roles: readonly Role[];
  owner?: true;
  creator?: true;
}

export interface KindRule {
  category: NoticeCategory;
  level: NoticeLevel;
  receivers: Receivers;
  /** Work a group shares, with a state of its own; otherwise news for one person. */
  item: boolean;
  /** A condition that comes and goes: its closed work makes way for the next under the same key. */
  recurring?: true;
  /** A holder may close it by hand: "I know", for a condition nothing else answers. */
  resolvable?: true;
  facts: Readonly<Record<string, FactType>>;
}

const STAFF: readonly Role[] = ["ADMIN", "ENGINEER"];
const ADMIN: readonly Role[] = ["ADMIN"];

/** Heartbeat reset reasons that mean the board crashed or lost power, as the board page's health card reads them. */
export const CRASH_RESETS: ReadonlySet<string> = new Set(["PANIC", "INT_WDT", "TASK_WDT", "WDT", "CPU_LOCKUP", "BROWNOUT", "PWR_GLITCH"]);

/** A crash older than this at its first heartbeat is history, not news (KEHOACH 10.11). */
export const RESET_NEWS_HOURS = 24;

/** Jobs and chains that ended longer ago than this are left out of the sweep, so a first deploy does not tell the past. */
export const JOB_NEWS_HOURS = 24;

/** One row per kind; a kind missing here does not compile (KEHOACH 10.11, 4.9). */
export const NOTICE_KINDS: Record<NoticeKind, KindRule> = {
  BOARD_OFFLINE: {
    category: "BOARDS",
    level: "WARNING",
    receivers: { roles: STAFF, owner: true },
    item: true,
    recurring: true,
    resolvable: true,
    facts: { since: "time" },
  },
  // The worst of the card's troubles: NO_CARD, WRITE_FAILED, CARD_FULL, with the numbers the heartbeat gave.
  BOARD_CARD: {
    category: "BOARDS",
    level: "WARNING",
    receivers: { roles: STAFF, owner: true },
    item: true,
    recurring: true,
    resolvable: true,
    facts: { problem: "string", freeMib: "number", totalMib: "number", writeFailures: "number" },
  },
  // ANTENNA_OPEN, or NO_FIX since the last position the board had.
  BOARD_GPS: {
    category: "BOARDS",
    level: "WARNING",
    receivers: { roles: STAFF, owner: true },
    item: true,
    recurring: true,
    resolvable: true,
    facts: { problem: "string", since: "time" },
  },
  BOARD_RAM_LOW: {
    category: "BOARDS",
    level: "WARNING",
    receivers: { roles: STAFF },
    item: true,
    recurring: true,
    resolvable: true,
    facts: { minKib: "number", floorKib: "number" },
  },
  BOARD_RESET: {
    category: "BOARDS",
    level: "WARNING",
    receivers: { roles: STAFF },
    item: false,
    facts: { reason: "string", bootAt: "time" },
  },
  // OFFERED, DONE or FAILED, and when the update began; no version reaches an end user (KEHOACH 10.4).
  BOARD_UPDATE: {
    category: "BOARDS",
    level: "INFO",
    receivers: { roles: [], owner: true },
    item: false,
    facts: { stage: "string", since: "time" },
  },
  UPDATE_FAILED: {
    category: "BOARDS",
    level: "WARNING",
    receivers: { roles: STAFF },
    item: true,
    recurring: true,
    resolvable: true,
    facts: { release: "string", version: "string", state: "string", result: "string" },
  },
  BOARD_PENDING: {
    category: "BOARDS",
    level: "ACTION",
    receivers: { roles: STAFF },
    item: true,
    facts: {},
  },
  BOARD_CLAIMED: {
    category: "BOARDS",
    level: "INFO",
    receivers: { roles: STAFF },
    item: false,
    facts: {},
  },
  CAPTURE_STUCK: {
    category: "BOARDS",
    level: "WARNING",
    receivers: { roles: STAFF },
    item: true,
    recurring: true,
    resolvable: true,
    facts: { count: "number", hours: "number" },
  },
  // A picture the board scored short of the check of KEHOACH 3.19: its first reason and how many it has.
  CAPTURE_RETAKE: {
    category: "BOARDS",
    level: "INFO",
    receivers: { roles: [], owner: true },
    item: false,
    facts: { reason: "string", reasons: "number" },
  },
  SAMPLE_REQUEST: {
    category: "RECORDING",
    level: "ACTION",
    receivers: { roles: [], owner: true },
    item: true,
    facts: { phrases: "number", styles: "number", takes: "number", perPerson: "number" },
  },
  SAMPLE_AGAIN: {
    category: "RECORDING",
    level: "INFO",
    receivers: { roles: [], owner: true },
    item: false,
    facts: { count: "number" },
  },
  SAMPLES_WAITING: {
    category: "RECORDING",
    level: "ACTION",
    receivers: { roles: STAFF },
    item: true,
    recurring: true,
    facts: { count: "number", hours: "number" },
  },
  JOB_DONE: {
    category: "TRAINING",
    level: "INFO",
    receivers: { roles: [], creator: true },
    item: false,
    facts: { name: "string" },
  },
  JOB_FAILED: {
    category: "TRAINING",
    level: "WARNING",
    receivers: { roles: STAFF },
    item: false,
    facts: { name: "string" },
  },
  // SERVICE_DOWN, WORKER_LOST, QUEUE_STUCK, DISK_LOW or PARTITION_MISSING, with what it names (KEHOACH 10.11).
  SYSTEM_ALERT: {
    category: "SYSTEM",
    level: "CRITICAL",
    receivers: { roles: ADMIN },
    item: true,
    recurring: true,
    resolvable: true,
    facts: { check: "string", name: "string", count: "number", freePct: "number", since: "time" },
  },
  ACCOUNT_LOCKED: {
    category: "SYSTEM",
    level: "WARNING",
    receivers: { roles: ADMIN },
    item: false,
    facts: { minutes: "number", at: "time" },
  },
};

export function kebab(name: string): string {
  return name.toLowerCase().replaceAll("_", "-");
}

/** Whether a role can ever receive a kind: Settings offers only these (KEHOACH 10.11). */
export function receives(kind: NoticeKind, role: Role): boolean {
  const { receivers } = NOTICE_KINDS[kind];
  return receivers.roles.includes(role) || (receivers.owner === true && role === "USER") || (receivers.creator === true && role !== "USER");
}

/** Every channel Settings offers a switch for, in the order of its columns (KEHOACH 10.11). */
export const NOTICE_CHANNELS: readonly NoticeChannel[] = ["IN_APP", "PUSH"];

/** A switch the person may turn: a work item's in-app row stays on, since the work stays theirs; its push may go quiet. */
export function mutable(kind: NoticeKind, channel: NoticeChannel): boolean {
  return channel === "PUSH" || !NOTICE_KINDS[kind].item;
}

/** Whether facts fit what the kind declares; a key the table does not name is refused (KEHOACH 10.11). */
export function factsFit(kind: NoticeKind, facts: Record<string, unknown>): boolean {
  const allowed = NOTICE_KINDS[kind].facts;
  return Object.entries(facts).every(([key, value]) => {
    const type = allowed[key];
    if (type === undefined) {
      return false;
    }
    if (type === "time") {
      return typeof value === "string" && !Number.isNaN(Date.parse(value));
    }
    return typeof value === type;
  });
}
