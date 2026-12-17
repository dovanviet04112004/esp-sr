"use client";

import type { ActionKind, ActivityObject } from "@/components/activities/shared";
import type { BoardCount, CaptureDetail } from "@/components/captures/shared";
import type { Page } from "@/lib/socket";

export type EntryState = "OPEN" | "DONE" | "STOPPED" | "TIMEOUT";

/** One action of an entry: what was asked, whether it was answered, and the capture that shows it (KEHOACH 10.17). */
export interface EntryAction {
  kind: ActionKind;
  objects: ActivityObject[];
  ok: boolean;
  tries: number;
  captureId: string | null;
}

/** One piece of work with its captures, as GET /journal answers it. */
export interface Entry {
  id: string;
  activityId: string | null;
  name: string;
  state: EntryState;
  guided: boolean;
  corrected: boolean;
  startedAt: string;
  device: { deviceId: string; name: string | null };
  actions: EntryAction[];
  captures: CaptureDetail[];
}

export type EntryPage = Page<Entry>;

export interface EntryCounts {
  total: number;
  states: Record<EntryState, number>;
  activities: { key: string; name: string; count: number }[];
  devices: BoardCount[];
  /** Captures of this reader that belong to no entry. */
  loose: number;
}

// An entry a board is still leading is a few minutes old; one still open after this was cut off.
const kLiveMs = 15 * 60_000;

/** An entry as people ask after it: under way, whole, or short of something. */
export function standingOf(entry: Entry, now = Date.now()): "LIVE" | "WHOLE" | "SHORT" {
  if (entry.state === "OPEN" && now - new Date(entry.startedAt).getTime() < kLiveMs) {
    return "LIVE";
  }
  return entry.actions.every((action) => action.ok) ? "WHOLE" : "SHORT";
}
