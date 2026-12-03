import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useSyncExternalStore } from "react";
import { io, type Socket } from "socket.io-client";

import { api } from "./api";
import { useSession } from "./auth";

/** The api's socket path behind Traefik, and the namespace the board news comes on (KEHOACH 10.12). */
const SOCKET_PATH = "/ws";
const NAMESPACE = "/feed";

export type LinkState = "connecting" | "live" | "down";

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
  owner: { id: string; name: string; email: string } | null;
  heartbeat: Record<string, unknown> | null;
  sensors: Record<string, unknown> | null;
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
  sensorsAt: string | null;
  events: DeviceEventRow[];
}

interface News<T> {
  deviceId: string;
  body: T;
}

/** The query keys the device pages read, so the socket updates exactly what is on screen. */
export const DEVICE_KEYS = {
  list: ["devices", "list"] as const,
  pending: ["devices", "pending"] as const,
  one: (deviceId: string) => ["devices", "one", deviceId] as const,
};

const EVENTS_KEPT = 50;

/** Boards waiting to be taken in, kept current by the socket; the menu's count and the device list share it. */
export function usePendingDevices(staff: boolean) {
  return useQuery({ queryKey: DEVICE_KEYS.pending, queryFn: () => api<DeviceRow[]>("/devices/pending"), enabled: staff });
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

function place(rows: DeviceRow[] | undefined, row: DeviceRow, keep: boolean): DeviceRow[] | undefined {
  if (!rows) {
    return rows;
  }
  const rest = rows.filter((one) => one.deviceId !== row.deviceId);
  return keep ? [row, ...rest].sort((a, b) => Number(b.online) - Number(a.online) || a.deviceId.localeCompare(b.deviceId)) : rest;
}

function onDevice(cache: QueryClient, { body }: News<DeviceRow>): void {
  cache.setQueryData<DeviceRow[]>(DEVICE_KEYS.list, (rows) => place(rows, body, body.status === "ACTIVE"));
  cache.setQueryData<DeviceRow[]>(DEVICE_KEYS.pending, (rows) => place(rows, body, body.status === "PENDING"));
  cache.setQueryData<DeviceDetail>(DEVICE_KEYS.one(body.deviceId), (held) => (held ? { ...held, ...body } : held));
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
      }
      everLive = true;
    });
    socket.on("disconnect", () => setState("down"));
    socket.on("connect_error", () => setState("down"));
    socket.on("device", (news: News<DeviceRow>) => onDevice(cache, news));
    socket.on("telemetry", (news: News<Record<string, unknown>>) => onTelemetry(cache, news));
    socket.on("event", (news: News<Record<string, unknown>>) => onEvent(cache, news));
    return () => {
      socket.close();
    };
  }, [accessToken, cache]);
}
