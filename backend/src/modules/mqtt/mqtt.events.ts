import type { TopicId } from "../../common/generated/topics.js";

/** The up topics the bridge takes in now, each re-emitted on the bus under its own name (KEHOACH 10.6). */
export const BOARD_EVENT = {
  status: "board.status",
  heartbeat: "board.heartbeat",
  telemetry: "board.telemetry",
  event: "board.event",
  sensors: "board.sensors",
  claim_ask: "board.claim_ask",
  recorder_ask: "board.recorder_ask",
  roster: "board.roster",
  image: "board.image",
  note: "board.note",
  file: "board.file",
  record: "board.record",
  wifi: "board.wifi",
  hardware: "board.hardware",
  clip_ask: "board.clip_ask",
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

/** The payload of up/image, up/note and up/file on the bus: one whole file, every chunk's crc32 checked (KEHOACH 10.6). */
export interface BoardFile {
  boot: number;
  seq: number;
  flags: number;
  bytes: Buffer;
}
