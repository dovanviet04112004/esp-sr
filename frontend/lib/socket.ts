import { useQuery, useQueryClient, type InfiniteData, type QueryClient } from "@tanstack/react-query";
import { useEffect, useSyncExternalStore } from "react";
import { io, type Socket } from "socket.io-client";

import { api } from "./api";
import { useSession, whenAccountLeft } from "./auth";
import type { Feature } from "./generated/features";
import type { HardwarePayload } from "./generated/hardware";

/** The api's socket path behind Traefik, and the namespace the board news comes on (KEHOACH 10.12). */
const SOCKET_PATH = "/ws";
const NAMESPACE = "/feed";

export type LinkState = "connecting" | "live" | "down";
/** A board row's update label (KEHOACH 10.10): behind the newest, moving to it, or stopped by a failed attempt. */
export type BoardUpdateLabel = "BEHIND" | "UPDATING" | "FAILED";

/** A board's product line, as the api names it to staff (KEHOACH 10.6). */
export interface DeviceProject {
  id: string;
  key: string;
  name: string;
}

/** A command set holds commands done at once, or kinds of work a board guides, never both (KEHOACH 10.17). */
export type CommandSetKind = "COMMANDS" | "ACTIVITIES";
export type SetState = "NONE" | "BEHIND" | "SENT" | "RUNNING" | "REFUSED";

export interface DeviceRow {
  deviceId: string;
  name: string | null;
  status: "PENDING" | "ACTIVE";
  chip: string | null;
  board: string | null;
  online: boolean;
  lastSeenAt: string | null;
  fwVersion: string | null;
  modelsVersion: string | null;
  visionVersion: string | null;
  ip: string | null;
  webPin: string | null;
  webPinSent: boolean;
  owner: { id: string; name: string; email: string | null; phone: string | null } | null;
  heartbeat: Record<string, unknown> | null;
  sensors: Record<string, unknown> | null;
  roster: Record<string, unknown> | null;
  wifi: Record<string, unknown> | null;
  volumePercent: number | null;
  commandSet: { id: string; name: string; kind: CommandSetKind } | null;
  commandsVersion: number | null;
  commandsSentAt: string | null;
  commandsBehind: boolean;
  commandsRefusal: string | null;
  /** Where the board stands with that set: on its way, or in use as its heartbeat says (KEHOACH 10.17). */
  setState: SetState;
  update: BoardUpdateLabel | null;
  /** Null for a USER, who sees no project. */
  project: DeviceProject | null;
  /** What the board can do, as it reports it; every card and order of its page is picked by these (KEHOACH 10.6). */
  features: Feature[];
}

export interface DeviceEventRow {
  id: string;
  kind: string;
  receivedAt: string;
  payload: Record<string, unknown>;
}

export interface DeviceDetail extends DeviceRow {
  telemetry: Record<string, unknown> | null;
  heartbeatAt: string | null;
  /** The board's parts and pins as it reports them on up/hardware; null for a USER and before the board sends one. */
  hardware: HardwarePayload | null;
  hardwareAt: string | null;
  sensorsAt: string | null;
  rosterAt: string | null;
  events: DeviceEventRow[];
}

/** One page of a list as the api answers it (KEHOACH 10.12). */
export interface Page<T> {
  rows: T[];
  total: number;
  totalIsExact?: boolean;
  next?: string | null;
}

export interface DeviceCounts {
  all: number;
  online: number;
  offline: number;
  pending: number;
  update: number;
  chips: Record<"esp32s3" | "esp32s31", number>;
  /** Each project with boards, for the filter's choices; empty for a USER. */
  projects: (DeviceProject & { count: number })[];
  /** Every feature among the boards the viewer sees: the menu and the home show what one of them can do. */
  features: Feature[];
}

interface News<T> {
  deviceId: string;
  body: T;
}

/** The query keys the device pages read, so the socket updates exactly what is on screen. */
export const DEVICE_KEYS = {
  lists: ["devices", "list"] as const,
  list: (filter: string) => ["devices", "list", filter] as const,
  counts: ["devices", "counts"] as const,
  one: (deviceId: string) => ["devices", "one", deviceId] as const,
};
// News that moves a row between filters, or names a board no loaded page holds, reads the lists again at most this often.
const kRereadMs = 2_000;
const kSampleRereadMs = 300;

/** The query keys the Ảnh pages and the board's latest-picture card read; a new capture rereads them all (KEHOACH 10.12). */
export const CAPTURE_KEYS = {
  all: ["captures"] as const,
  list: (filter: string) => ["captures", "list", filter] as const,
  counts: (filter: string) => ["captures", "counts", filter] as const,
  one: (id: string) => ["captures", "one", id] as const,
};

/** The query keys the pages of Theo việc read; a capture or an entry's news rereads them all (KEHOACH 10.17). */
export const ENTRY_KEYS = {
  all: ["journal"] as const,
  list: (filter: string) => ["journal", "list", filter] as const,
  counts: (filter: string) => ["journal", "counts", filter] as const,
  one: (id: string) => ["journal", "one", id] as const,
};

/** The query keys the sample pages and the recording page read; sample news rereads them all (KEHOACH 10.8). */
export const SAMPLE_KEYS = {
  all: ["samples"] as const,
  list: (filter: string) => ["samples", "list", filter] as const,
  counts: (filter: string) => ["samples", "counts", filter] as const,
  session: (id: string) => ["samples", "session", id] as const,
  sessions: (filter: string) => ["samples", "sessions", filter] as const,
  recorders: (deviceId: string) => ["samples", "recorders", deviceId] as const,
  works: (filter: string) => ["samples", "works", filter] as const,
  work: (id: string) => ["samples", "work", id] as const,
};

/** The query keys the Bản mới nhất card, a board's Cập nhật card and a release's button read; rollout news rereads them all. */
export const ROLLOUT_KEYS = {
  all: ["rollouts"] as const,
  fleet: ["rollouts", "fleet"] as const,
  board: (deviceId: string) => ["rollouts", "board", deviceId] as const,
  ofRelease: (releaseId: string) => ["rollouts", "release", releaseId] as const,
  releasesOf: (deviceId: string, kind: string, search: string) => ["rollouts", "releases", deviceId, kind, search] as const,
};

/** The query key of the Dự án tab; a project's edit or a board taken in rereads it. */
export const PROJECT_KEYS = {
  all: ["projects"] as const,
};

const EVENTS_KEPT = 12;

/** The query keys of the bell, /notifications and Settings; a socket's notice news rereads them (KEHOACH 10.11). */
export const NOTICE_KEYS = {
  all: ["notifications"] as const,
  page: (filter: string) => ["notifications", "page", filter] as const,
  bell: (status: string) => ["notifications", "bell", status] as const,
  counts: ["notifications", "counts"] as const,
  prefs: ["notifications", "preferences"] as const,
};

// The right column and the home cards name a few boards and leave the rest to the list's filter.
export const FEW_DEVICES = 5;

/** A few boards of one filter, read like the list itself, for a card that leads to that filter (KEHOACH 10.12). */
export function useFewDevices(show: "pending" | "offline", enabled = true) {
  return useQuery({
    queryKey: DEVICE_KEYS.list(`few:${show}`),
    enabled,
    queryFn: () => api<Page<DeviceRow>>(`/devices?show=${show}&take=${FEW_DEVICES}`),
  });
}

/** How many boards stand in each state and on each chip; the filter's choices and the menu's waiting count share it. */
export function useDeviceCounts() {
  return useQuery({ queryKey: DEVICE_KEYS.counts, queryFn: () => api<DeviceCounts>("/devices/counts") });
}

/** The features of the boards the viewer sees, or null while they load (KEHOACH 10.6). */
export function useReach(): readonly Feature[] | null {
  return useDeviceCounts().data?.features ?? null;
}

/** How many samples wait for a person: the number on Thu mẫu's entry and on its Chờ duyệt tile (KEHOACH 10.12). */
export function useReviewCount(enabled = true) {
  return useQuery({ queryKey: SAMPLE_KEYS.counts(""), enabled, queryFn: () => api<{ REVIEW: number }>("/samples/counts"), select: (counts) => counts.REVIEW });
}

let state: LinkState = "connecting";
// A renewed token opens a new socket; whatever came between the two was missed too.
let everLive = false;
const listeners = new Set<() => void>();

function setState(next: LinkState): void {
  state = next;
  for (const listener of listeners) {
    listener();
  }
}

/** Whether the live feed is up; a page says so when it is not (KEHOACH 10.12). */
export function useLinkState(): LinkState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
    () => "connecting",
  );
}

type Listed = Page<DeviceRow> | InfiniteData<Page<DeviceRow>>;

let reread: ReturnType<typeof setTimeout> | undefined;
let capturesReread: ReturnType<typeof setTimeout> | undefined;
let rolloutsReread: ReturnType<typeof setTimeout> | undefined;
let samplesReread: ReturnType<typeof setTimeout> | undefined;
let noticesReread: ReturnType<typeof setTimeout> | undefined;
// Each board's registry state and link as the last news gave them; a heartbeat that changes neither moves no row.
const standing = new Map<string, string>();

whenAccountLeft(() => {
  clearTimeout(reread);
  reread = undefined;
  clearTimeout(capturesReread);
  capturesReread = undefined;
  clearTimeout(rolloutsReread);
  rolloutsReread = undefined;
  clearTimeout(samplesReread);
  samplesReread = undefined;
  clearTimeout(noticesReread);
  noticesReread = undefined;
  standing.clear();
  everLive = false;
});

// A capture is a new row at the top of every list it belongs to, so the lists and counts are read again, gathered.
function onCapture(cache: QueryClient): void {
  capturesReread ??= setTimeout(() => {
    capturesReread = undefined;
    void cache.invalidateQueries({ queryKey: CAPTURE_KEYS.all });
    void cache.invalidateQueries({ queryKey: ENTRY_KEYS.all });
  }, kRereadMs);
}

// An offer or a board's report after one moves the rollout views and the rows' update labels, read again, gathered.
function onRollout(cache: QueryClient): void {
  rolloutsReread ??= setTimeout(() => {
    rolloutsReread = undefined;
    void cache.invalidateQueries({ queryKey: ROLLOUT_KEYS.all });
    void cache.invalidateQueries({ queryKey: DEVICE_KEYS.lists });
    void cache.invalidateQueries({ queryKey: DEVICE_KEYS.counts });
  }, kRereadMs);
}

// A sample checked, reviewed or sent moves what a session and the lists show; a person waits on it, so the wait is short.
function onSample(cache: QueryClient): void {
  samplesReread ??= setTimeout(() => {
    samplesReread = undefined;
    void cache.invalidateQueries({ queryKey: SAMPLE_KEYS.all });
  }, kSampleRereadMs);
}

/** A notice news as the socket sends it: a row new to the reader, work that changed state, or rows the reader marked. */
interface NoticeNews {
  op?: "new" | "item" | "read";
  id?: string;
  state?: string;
}

// Work that closed needs no push left on this device's lock screen; its tag is the work's id (KEHOACH 10.11).
function dropShown(tag: string): void {
  void navigator.serviceWorker
    ?.getRegistration()
    .then((worker) => worker?.getNotifications({ tag }))
    .then((shown) => shown?.forEach((one) => one.close()))
    .catch(() => undefined);
}

// Notice news names only references (KEHOACH 10.11): the bell and the page read again, gathered in a short beat.
function onNotice(cache: QueryClient, news: NoticeNews): void {
  if (news.op === "item" && news.state !== "OPEN" && news.id) {
    dropShown(news.id);
  }
  noticesReread ??= setTimeout(() => {
    noticesReread = undefined;
    void cache.invalidateQueries({ queryKey: NOTICE_KEYS.all });
  }, kSampleRereadMs);
}

function rereadSoon(cache: QueryClient): void {
  reread ??= setTimeout(() => {
    reread = undefined;
    void cache.invalidateQueries({ queryKey: DEVICE_KEYS.lists });
    void cache.invalidateQueries({ queryKey: DEVICE_KEYS.counts });
  }, kRereadMs);
}

/** The row in place wherever a loaded page holds it; whether any did, and whether it kept its state and link. */
function patch(held: Listed | undefined, row: DeviceRow, seen: { found: boolean; moved: boolean }): Listed | undefined {
  const swap = (page: Page<DeviceRow>): Page<DeviceRow> => ({
    ...page,
    rows: page.rows.map((one) => {
      if (one.deviceId !== row.deviceId) {
        return one;
      }
      seen.found = true;
      seen.moved ||= one.status !== row.status || one.online !== row.online;
      return row;
    }),
  });
  if (!held) {
    return held;
  }
  return "pages" in held ? { ...held, pages: held.pages.map(swap) } : swap(held);
}

function onDevice(cache: QueryClient, { body }: News<DeviceRow>): void {
  const seen = { found: false, moved: false };
  cache.setQueriesData<Listed>({ queryKey: DEVICE_KEYS.lists }, (held) => patch(held, body, seen));
  cache.setQueryData<DeviceDetail>(DEVICE_KEYS.one(body.deviceId), (held) => (held ? { ...held, ...body } : held));
  const now = `${body.status}:${String(body.online)}`;
  const was = standing.get(body.deviceId);
  standing.set(body.deviceId, now);
  if (seen.moved || (!seen.found && was !== now)) {
    rereadSoon(cache);
  }
}

function onTelemetry(cache: QueryClient, { deviceId, body }: News<Record<string, unknown>>): void {
  cache.setQueryData<DeviceDetail>(DEVICE_KEYS.one(deviceId), (held) => (held ? { ...held, telemetry: body } : held));
}

function onEvent(cache: QueryClient, { deviceId, body }: News<Record<string, unknown>>): void {
  const row: DeviceEventRow = { id: `live-${Date.now()}`, kind: String(body.kind), receivedAt: new Date().toISOString(), payload: body };
  cache.setQueryData<DeviceDetail>(DEVICE_KEYS.one(deviceId), (held) =>
    held ? { ...held, events: [row, ...held.events].slice(0, EVENTS_KEPT) } : held,
  );
}

/** Hold the one socket a signed-in browser needs; the dashboard frame mounts it. */
export function useLiveFeed(): void {
  const { accessToken } = useSession();
  const cache = useQueryClient();
  useEffect(() => {
    if (!accessToken) {
      return;
    }
    setState("connecting");
    const socket: Socket = io(NAMESPACE, { path: SOCKET_PATH, auth: { token: accessToken }, transports: ["websocket"] });
    socket.on("connect", () => {
      setState("live");
      // News sent while the socket was down never arrives, so what is on screen is read again.
      if (everLive) {
        void cache.invalidateQueries({ queryKey: ["devices"] });
        void cache.invalidateQueries({ queryKey: CAPTURE_KEYS.all });
        void cache.invalidateQueries({ queryKey: ENTRY_KEYS.all });
        void cache.invalidateQueries({ queryKey: ROLLOUT_KEYS.all });
        void cache.invalidateQueries({ queryKey: SAMPLE_KEYS.all });
        void cache.invalidateQueries({ queryKey: NOTICE_KEYS.all });
      }
      everLive = true;
    });
    socket.on("disconnect", () => setState("down"));
    socket.on("connect_error", () => setState("down"));
    socket.on("device", (news: News<DeviceRow>) => onDevice(cache, news));
    socket.on("telemetry", (news: News<Record<string, unknown>>) => onTelemetry(cache, news));
    socket.on("event", (news: News<Record<string, unknown>>) => onEvent(cache, news));
    socket.on("capture", () => onCapture(cache));
    socket.on("entry", () => onCapture(cache));
    socket.on("rollout", () => onRollout(cache));
    socket.on("sample", () => onSample(cache));
    socket.on("notice", (news: NoticeNews) => onNotice(cache, news));
    return () => {
      socket.close();
    };
  }, [accessToken, cache]);
}
