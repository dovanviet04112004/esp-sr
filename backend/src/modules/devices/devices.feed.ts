/** The bus event a board's news travels on to the sockets; realtime decides who hears it (KEHOACH 10.12). */
export const BOARD_FEED = "feed.board";

export interface BoardFeed {
  feed: "device" | "telemetry" | "event" | "capture" | "rollout" | "sample";
  deviceId: string;
  ownerId: string | null;
  /** A PENDING board's news goes to staff only. */
  active: boolean;
  body: unknown;
}
