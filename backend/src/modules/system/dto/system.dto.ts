import { ApiProperty } from "@nestjs/swagger";

import { DeviceCountsView } from "../../devices/dto/device.dto.js";

export const SERVICES = ["postgres", "redis", "minio", "mqtt"] as const;
export type ServiceName = (typeof SERVICES)[number];

export const SERVICE_STATES = ["UP", "DOWN", "OFF"] as const;
export type ServiceState = (typeof SERVICE_STATES)[number];

export class ServiceHealthView {
  @ApiProperty({ enum: SERVICES, description: "Dịch vụ api cần: Postgres, Redis, MinIO, hay cầu MQTT tới broker", example: "postgres" })
  name!: ServiceName;

  @ApiProperty({
    enum: SERVICE_STATES,
    description: "UP: trả lời trong hạn; DOWN: không trả lời hay quá hạn; OFF: api không được cấu hình để dùng nó (thiếu MINIO_URL, MQTT_URL)",
    example: "UP",
  })
  state!: ServiceState;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: "Phép thử chờ câu trả lời bao lâu, mili giây; null khi không UP, và luôn null với MQTT, vốn là trạng thái kết nối",
    example: 1.4,
  })
  latencyMs!: number | null;
}

export class WorkerHealthView {
  @ApiProperty({ description: "Tên máy", example: "dev-pc" })
  name!: string;

  @ApiProperty({ description: "Máy có GPU", example: true })
  gpu!: boolean;

  @ApiProperty({ description: "Commit repo máy ấy chạy", example: "ab46eb05c1d2e3f4" })
  commit!: string;

  @ApiProperty({ description: "Máy còn báo trong WORKER_LOST_SECONDS vừa qua; false là vắng", example: true })
  live!: boolean;

  @ApiProperty({ format: "date-time", description: "Lần cuối máy báo, giờ UTC", example: "2026-12-04T09:40:00.000Z" })
  beatAt!: string;
}

export class JobQueueView {
  @ApiProperty({ description: "Bước chuỗi học chờ người chọn giá trị (WAITING)", example: 0 })
  waiting!: number;

  @ApiProperty({ description: "Job chờ máy nhận (QUEUED), kể cả bước chuỗi chờ bước trước xong", example: 2 })
  queued!: number;

  @ApiProperty({ description: "Trong số job chờ, số job cần GPU", example: 1 })
  queuedGpu!: number;

  @ApiProperty({
    description: "Job đang chạy hay đang dừng (RUNNING, CANCELLING) trên máy còn báo; job của máy đã vắng không tính, như GET /jobs/counts",
    example: 1,
  })
  running!: number;
}

export class TableKeepView {
  @ApiProperty({ enum: ["Telemetry", "DeviceEvent", "SensorReading", "TrackPoint"], description: "Bảng lớn dần, chia phân vùng theo tháng (KẾ HOẠCH §10.5)", example: "SensorReading" })
  table!: string;

  @ApiProperty({ description: "Số ngày bảng giữ dòng (TELEMETRY_KEEP_DAYS, EVENT_KEEP_DAYS, SENSOR_KEEP_DAYS)", example: 90 })
  keepDays!: number;

  @ApiProperty({ description: "Số tháng đang có phân vùng, kể cả tháng sau", example: 4 })
  months!: number;

  @ApiProperty({ type: String, nullable: true, description: "Tháng cũ nhất còn giữ, YYYY-MM; null khi chưa có phân vùng nào", example: "2026-09" })
  oldest!: string | null;

  @ApiProperty({ description: "Phân vùng của tháng sau đã có; false là dòng của tháng sau sẽ bị từ chối", example: true })
  nextMonth!: boolean;
}

export class StorageView {
  @ApiProperty({ type: Number, nullable: true, description: "Cỡ cơ sở dữ liệu Postgres, byte; null khi Postgres không trả lời", example: 26214400 })
  databaseBytes!: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: "Dung lượng dùng được của ổ MinIO, byte, theo số đo của chính MinIO; null khi MinIO tắt, không trả lời hay không cho đọc số đo",
    example: 1026108821504,
  })
  diskTotalBytes!: number | null;

  @ApiProperty({ type: Number, nullable: true, description: "Phần còn trống của ổ ấy, byte", example: 986219905024 })
  diskFreeBytes!: number | null;

  @ApiProperty({ type: Number, nullable: true, description: "Tổng cỡ mọi file trong MinIO, byte, theo lần quét gần nhất của MinIO", example: 31567 })
  objectsBytes!: number | null;

  @ApiProperty({ type: Number, nullable: true, description: "Số file trong MinIO theo lần quét ấy", example: 45 })
  objectsCount!: number | null;

  @ApiProperty({ description: "Còn trống dưới số phần trăm này thì ổ tính là sắp đầy (DISK_FREE_MIN_PCT)", example: 10 })
  diskFreeMinPct!: number;

  @ApiProperty({ type: [TableKeepView], nullable: true, description: "Các bảng lớn dần: hạn giữ, số tháng, phân vùng tháng sau; null khi Postgres không trả lời" })
  tables!: TableKeepView[] | null;
}

export class RefusedTopicView {
  @ApiProperty({ description: "Topic của tin board gửi, như status, sensors, record", example: "sensors" })
  topic!: string;

  @ApiProperty({ description: "Số tin của topic ấy cầu MQTT bỏ vì sai khuôn từ lúc api chạy", example: 2 })
  count!: number;
}

export class SystemHealthView {
  @ApiProperty({ format: "date-time", description: "Lúc api đọc các số này, giờ UTC", example: "2026-12-04T09:40:05.000Z" })
  checkedAt!: string;

  @ApiProperty({ type: [ServiceHealthView], description: "Từng dịch vụ api cần, theo thứ tự Postgres, Redis, MinIO, MQTT" })
  services!: ServiceHealthView[];

  @ApiProperty({ type: [RefusedTopicView], description: "Tin board gửi mà cầu MQTT bỏ vì sai khuôn, theo topic, nhiều trước; trống là chưa bỏ tin nào" })
  refused!: RefusedTopicView[];

  @ApiProperty({ type: [WorkerHealthView], nullable: true, description: "Máy chạy job đã từng báo, máy báo gần nhất trước; null khi Postgres không trả lời" })
  workers!: WorkerHealthView[] | null;

  @ApiProperty({ description: "Máy thôi báo quá số giây này là vắng (WORKER_LOST_SECONDS)", example: 120 })
  workerLostS!: number;

  @ApiProperty({ type: JobQueueView, nullable: true, description: "Hàng đợi job; null khi Postgres không trả lời" })
  queue!: JobQueueView | null;

  @ApiProperty({ type: StorageView, description: "Ổ đĩa của MinIO và cỡ cơ sở dữ liệu" })
  storage!: StorageView;

  @ApiProperty({ type: DeviceCountsView, nullable: true, description: "Số board như GET /devices/counts; null khi Postgres không trả lời" })
  boards!: DeviceCountsView | null;
}

export class WatchedView {
  @ApiProperty({ format: "date-time", description: "Lúc lượt canh vừa chạy, giờ UTC", example: "2026-12-07T01:00:00.000Z" })
  watchedAt!: string;
}
