import type { TopicId } from "../../common/generated/topics.js";

/** The up topics the bridge takes in now, each re-emitted on the bus under its own name (KEHOACH 10.6). */
export const BOARD_EVENT = {
  status: "board.status",
  heartbeat: "board.heartbeat",
  telemetry: "board.telemetry",
  event: "board.event",
  sensors: "board.sensors",
  claim_ask: "board.claim_ask",
  roster: "board.roster",
} as const satisfies Partial<Record<TopicId, string>>;

export type BoardTopic = keyof typeof BOARD_EVENT;

/** One message that passed its schema, with the board the topic named; retained is the broker's kept copy. */
export interface BoardMessage<T = unknown> {
  topic: BoardTopic;
  deviceId: string;
  payload: T;
  receivedAt: Date;
  retained: boolean;
}
