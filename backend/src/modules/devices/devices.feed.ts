/** The bus event a board's news travels on to the sockets; realtime decides who hears it (KEHOACH 10.12). */
export const BOARD_FEED = "feed.board";

export interface BoardFeed {
  feed: "device" | "telemetry" | "event" | "capture" | "entry" | "rollout" | "sample";
  deviceId: string;
  ownerId: string | null;
  /** A PENDING board's news goes to staff only. */
  active: boolean;
  body: unknown;
  /** What a USER owner hears instead of body, without the technical parts (KEHOACH 10.4); null for nothing. */
  forOwner?: unknown;
}

/** The bus event of a board taken into the registry by staff or by its owner's claim link: its project's defaults go
 *  to it (KEHOACH 10.6). */
export const DEVICE_ACCEPTED = "device.accepted";

export interface DeviceAccepted {
  deviceId: string;
  actorId: string;
}

/** The bus event of a board that changed hands (KEHOACH 10.7): its recorders and open recording work go with the owner. */
export const DEVICE_HANDED_OVER = "device.handed_over";
