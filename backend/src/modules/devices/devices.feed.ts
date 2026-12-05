/** The bus event a board's news travels on to the sockets; realtime decides who hears it (KEHOACH 10.12). */
export const BOARD_FEED = "feed.board";

export interface BoardFeed {
  feed: "device" | "telemetry" | "event" | "capture" | "rollout" | "sample";
  deviceId: string;
  ownerId: string | null;
  /** A PENDING board's news goes to staff only. */
  active: boolean;
  body: unknown;
  /** What a USER owner hears instead of body, without the technical parts (KEHOACH 10.4); null for nothing. */
  forOwner?: unknown;
}

/** The bus event of a board that changed hands (KEHOACH 10.7): its recorders and open recording work go with the owner. */
export const DEVICE_HANDED_OVER = "device.handed_over";
