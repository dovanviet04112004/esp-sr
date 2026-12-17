import type { Icon as IconType } from "@phosphor-icons/react";
import {
  ArrowCircleUpIcon,
  CameraRotateIcon,
  CameraSlashIcon,
  CheckCircleIcon,
  CpuIcon,
  FileAudioIcon,
  GpsSlashIcon,
  HardDriveIcon,
  HardDrivesIcon,
  LockKeyIcon,
  MemoryIcon,
  MicrophoneIcon,
  SealCheckIcon,
  WarningCircleIcon,
  WarningOctagonIcon,
  WifiSlashIcon,
  XCircleIcon,
} from "@phosphor-icons/react";

import type { Role } from "@/lib/nav";

export type NoticeKind =
  | "BOARD_OFFLINE"
  | "BOARD_CARD"
  | "BOARD_GPS"
  | "BOARD_RAM_LOW"
  | "BOARD_RESET"
  | "BOARD_UPDATE"
  | "UPDATE_FAILED"
  | "BOARD_PENDING"
  | "BOARD_CLAIMED"
  | "CAPTURE_STUCK"
  | "CAPTURE_RETAKE"
  | "SAMPLE_REQUEST"
  | "SAMPLE_AGAIN"
  | "SAMPLES_WAITING"
  | "JOB_DONE"
  | "JOB_FAILED"
  | "SYSTEM_ALERT"
  | "ACCOUNT_LOCKED";

export type NoticeCategory = "BOARDS" | "RECORDING" | "TRAINING" | "SYSTEM";

export const NOTICE_CATEGORIES: readonly NoticeCategory[] = ["BOARDS", "RECORDING", "TRAINING", "SYSTEM"];

/** The shared state of a row of work, the same for every holder (KEHOACH 10.11). */
export interface NoticeItem {
  key: string;
  state: "OPEN" | "DONE" | "CLEARED" | "EXPIRED";
  outcome: "COMPLETED" | "ACCEPTED" | "RESOLVED" | null;
  actor: { id: string; name: string } | null;
  openedAt: string;
  closedAt: string | null;
  /** Whether this reader may press Xong on it. */
  resolvable: boolean;
}

/** What a notice is about, read through the reader's reach when it is read; hidden names nothing and opens nothing. */
export interface NoticeSubject {
  type: "DEVICE" | "WORK" | "QUEUE" | "JOB" | "CHAIN" | "USER" | "SYSTEM";
  id: string | null;
  hidden: boolean;
  name: string | null;
  deviceId: string | null;
  ownerName: string | null;
  login: string | null;
}

export interface Notice {
  id: string;
  kind: NoticeKind;
  category: NoticeCategory;
  level: "INFO" | "ACTION" | "WARNING" | "CRITICAL";
  facts: Readonly<Record<string, unknown>>;
  readAt: string | null;
  archivedAt: string | null;
  leftAt: string | null;
  raisedAt: string;
  createdAt: string;
  remindCount: number;
  item: NoticeItem | null;
  subject: NoticeSubject | null;
}

/** The catalogue keys under "notices" that name a kind in Settings or say one notice. */
export type NoticeSentence =
  | "label_BOARD_OFFLINE"
  | "line_BOARD_OFFLINE"
  | "label_BOARD_CARD"
  | "line_BOARD_CARD_NO_CARD"
  | "line_BOARD_CARD_WRITE_FAILED"
  | "line_BOARD_CARD_CARD_FULL"
  | "label_BOARD_GPS"
  | "line_BOARD_GPS_ANTENNA_OPEN"
  | "line_BOARD_GPS_NO_FIX"
  | "label_BOARD_RAM_LOW"
  | "line_BOARD_RAM_LOW"
  | "label_BOARD_RESET"
  | "line_BOARD_RESET"
  | "label_BOARD_UPDATE"
  | "line_BOARD_UPDATE_OFFERED"
  | "line_BOARD_UPDATE_DONE"
  | "line_BOARD_UPDATE_FAILED"
  | "label_UPDATE_FAILED"
  | "line_UPDATE_FAILED"
  | "line_UPDATE_FAILED_STUCK"
  | "label_BOARD_PENDING"
  | "line_BOARD_PENDING"
  | "label_BOARD_CLAIMED"
  | "line_BOARD_CLAIMED"
  | "line_BOARD_CLAIMED_owner"
  | "label_CAPTURE_STUCK"
  | "line_CAPTURE_STUCK"
  | "label_CAPTURE_RETAKE"
  | "line_CAPTURE_RETAKE"
  | "label_SAMPLE_REQUEST"
  | "line_SAMPLE_REQUEST"
  | "label_SAMPLE_AGAIN"
  | "line_SAMPLE_AGAIN"
  | "label_SAMPLES_WAITING"
  | "line_SAMPLES_WAITING"
  | "label_JOB_DONE"
  | "line_JOB_DONE_CHAIN"
  | "line_JOB_DONE_JOB"
  | "label_JOB_FAILED"
  | "line_JOB_FAILED_CHAIN"
  | "line_JOB_FAILED_JOB"
  | "label_SYSTEM_ALERT"
  | "line_SYSTEM_ALERT_SERVICE_DOWN"
  | "line_SYSTEM_ALERT_WORKER_LOST"
  | "line_SYSTEM_ALERT_QUEUE_STUCK"
  | "line_SYSTEM_ALERT_DISK_LOW"
  | "line_SYSTEM_ALERT_PARTITION_MISSING"
  | "label_ACCOUNT_LOCKED"
  | "line_ACCOUNT_LOCKED";

/** Who reads the notice, for the pages a role opens. */
export interface Reader {
  role: Role | null;
}

interface KindLook {
  icon: IconType;
  category: NoticeCategory;
  /** How Settings names the kind. */
  label: NoticeSentence;
  /** The sentence key of one notice, read off its facts. */
  line: (notice: Notice) => NoticeSentence;
  /** The page the notice opens, or null when it names nothing the reader may open (KEHOACH 10.11). */
  path: (notice: Notice, reader: Reader) => string | null;
}

function fact(notice: Notice, name: string): string {
  const value = notice.facts[name];
  return typeof value === "string" ? value : "";
}

function boardAt(notice: Notice, section?: string): string | null {
  const deviceId = notice.subject?.hidden ? null : notice.subject?.deviceId;
  if (!deviceId) {
    return null;
  }
  return section ? `/devices/${deviceId}?open=${section}` : `/devices/${deviceId}`;
}

// The health card is staff's alone, so an owner opens the board itself.
function healthAt(notice: Notice, reader: Reader): string | null {
  return boardAt(notice, reader.role === "USER" ? undefined : "health");
}

function runAt(notice: Notice): string | null {
  const subject = notice.subject;
  if (!subject?.id || subject.hidden) {
    return null;
  }
  return subject.type === "CHAIN" ? `/training/${subject.id}` : `/jobs/${subject.id}`;
}

function jobLine(notice: Notice, chain: NoticeSentence, job: NoticeSentence): NoticeSentence {
  return notice.subject?.type === "CHAIN" ? chain : job;
}

const CARD_LINES: Readonly<Record<string, NoticeSentence>> = {
  NO_CARD: "line_BOARD_CARD_NO_CARD",
  WRITE_FAILED: "line_BOARD_CARD_WRITE_FAILED",
  CARD_FULL: "line_BOARD_CARD_CARD_FULL",
};

const SYSTEM_LINES: Readonly<Record<string, NoticeSentence>> = {
  SERVICE_DOWN: "line_SYSTEM_ALERT_SERVICE_DOWN",
  WORKER_LOST: "line_SYSTEM_ALERT_WORKER_LOST",
  QUEUE_STUCK: "line_SYSTEM_ALERT_QUEUE_STUCK",
  DISK_LOW: "line_SYSTEM_ALERT_DISK_LOW",
  PARTITION_MISSING: "line_SYSTEM_ALERT_PARTITION_MISSING",
};

const UPDATE_LINES: Readonly<Record<string, NoticeSentence>> = {
  OFFERED: "line_BOARD_UPDATE_OFFERED",
  DONE: "line_BOARD_UPDATE_DONE",
  FAILED: "line_BOARD_UPDATE_FAILED",
};

/** One row per kind, the web's half of notice-kinds.ts; a kind missing here does not compile (KEHOACH 10.11). */
export const NOTICE_LOOK: Record<NoticeKind, KindLook> = {
  BOARD_OFFLINE: {
    icon: WifiSlashIcon,
    category: "BOARDS",
    label: "label_BOARD_OFFLINE",
    line: () => "line_BOARD_OFFLINE",
    path: (notice) => boardAt(notice),
  },
  BOARD_CARD: {
    icon: HardDriveIcon,
    category: "BOARDS",
    label: "label_BOARD_CARD",
    line: (notice) => CARD_LINES[fact(notice, "problem")] ?? "line_BOARD_CARD_NO_CARD",
    path: healthAt,
  },
  BOARD_GPS: {
    icon: GpsSlashIcon,
    category: "BOARDS",
    label: "label_BOARD_GPS",
    line: (notice) => (fact(notice, "problem") === "ANTENNA_OPEN" ? "line_BOARD_GPS_ANTENNA_OPEN" : "line_BOARD_GPS_NO_FIX"),
    path: (notice) => boardAt(notice, "sensors"),
  },
  BOARD_RAM_LOW: {
    icon: MemoryIcon,
    category: "BOARDS",
    label: "label_BOARD_RAM_LOW",
    line: () => "line_BOARD_RAM_LOW",
    path: healthAt,
  },
  BOARD_RESET: {
    icon: WarningOctagonIcon,
    category: "BOARDS",
    label: "label_BOARD_RESET",
    line: () => "line_BOARD_RESET",
    path: healthAt,
  },
  BOARD_UPDATE: {
    icon: ArrowCircleUpIcon,
    category: "BOARDS",
    label: "label_BOARD_UPDATE",
    line: (notice) => UPDATE_LINES[fact(notice, "stage")] ?? "line_BOARD_UPDATE_OFFERED",
    path: (notice) => boardAt(notice),
  },
  UPDATE_FAILED: {
    icon: XCircleIcon,
    category: "BOARDS",
    label: "label_UPDATE_FAILED",
    line: (notice) => (fact(notice, "state") === "STUCK" ? "line_UPDATE_FAILED_STUCK" : "line_UPDATE_FAILED"),
    path: (notice) => boardAt(notice, "update"),
  },
  BOARD_PENDING: {
    icon: CpuIcon,
    category: "BOARDS",
    label: "label_BOARD_PENDING",
    line: () => "line_BOARD_PENDING",
    path: (notice) => boardAt(notice),
  },
  BOARD_CLAIMED: {
    icon: SealCheckIcon,
    category: "BOARDS",
    label: "label_BOARD_CLAIMED",
    line: (notice) => (notice.subject?.ownerName ? "line_BOARD_CLAIMED_owner" : "line_BOARD_CLAIMED"),
    path: (notice) => boardAt(notice),
  },
  CAPTURE_STUCK: {
    icon: CameraSlashIcon,
    category: "BOARDS",
    label: "label_CAPTURE_STUCK",
    line: () => "line_CAPTURE_STUCK",
    path: (notice) => (notice.subject?.deviceId && !notice.subject.hidden ? `/captures?deviceId=${notice.subject.deviceId}` : null),
  },
  CAPTURE_RETAKE: {
    icon: CameraRotateIcon,
    category: "BOARDS",
    label: "label_CAPTURE_RETAKE",
    line: () => "line_CAPTURE_RETAKE",
    path: (notice) => (notice.subject?.id && !notice.subject.hidden ? `/captures?open=${notice.subject.id}` : null),
  },
  SAMPLE_REQUEST: {
    icon: MicrophoneIcon,
    category: "RECORDING",
    label: "label_SAMPLE_REQUEST",
    line: () => "line_SAMPLE_REQUEST",
    path: (notice) => boardAt(notice, "recorders"),
  },
  SAMPLE_AGAIN: {
    icon: FileAudioIcon,
    category: "RECORDING",
    label: "label_SAMPLE_AGAIN",
    line: () => "line_SAMPLE_AGAIN",
    path: (notice) => boardAt(notice, "recorders"),
  },
  SAMPLES_WAITING: {
    icon: FileAudioIcon,
    category: "RECORDING",
    label: "label_SAMPLES_WAITING",
    line: () => "line_SAMPLES_WAITING",
    path: (_notice, reader) => (reader.role === "USER" ? null : "/samples?status=REVIEW"),
  },
  JOB_DONE: {
    icon: CheckCircleIcon,
    category: "TRAINING",
    label: "label_JOB_DONE",
    line: (notice) => jobLine(notice, "line_JOB_DONE_CHAIN", "line_JOB_DONE_JOB"),
    path: runAt,
  },
  JOB_FAILED: {
    icon: WarningCircleIcon,
    category: "TRAINING",
    label: "label_JOB_FAILED",
    line: (notice) => jobLine(notice, "line_JOB_FAILED_CHAIN", "line_JOB_FAILED_JOB"),
    path: runAt,
  },
  SYSTEM_ALERT: {
    icon: HardDrivesIcon,
    category: "SYSTEM",
    label: "label_SYSTEM_ALERT",
    line: (notice) => SYSTEM_LINES[fact(notice, "check")] ?? "line_SYSTEM_ALERT_SERVICE_DOWN",
    path: (_notice, reader) => (reader.role === "ADMIN" ? "/system" : null),
  },
  ACCOUNT_LOCKED: {
    icon: LockKeyIcon,
    category: "SYSTEM",
    label: "label_ACCOUNT_LOCKED",
    line: () => "line_ACCOUNT_LOCKED",
    path: (notice, reader) => {
      const login = notice.subject?.hidden ? null : notice.subject?.login;
      return reader.role !== "ADMIN" ? null : login ? `/users?q=${encodeURIComponent(login)}` : "/users";
    },
  },
};
