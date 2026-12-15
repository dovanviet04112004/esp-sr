import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { JobStatus } from "@prisma/client";
import { Type } from "class-transformer";
import { ArrayMaxSize, IsArray, IsEnum, IsInt, IsOptional, IsString, Matches, MaxLength, Min } from "class-validator";

import { OffsetPageDto } from "../../../common/dto/pagination.dto.js";

const GOAL = /^[a-z][a-z0-9-]{0,63}$/;
// NAME=value as make takes it on the command line; the worker passes each one as it is, never through a shell.
const PARAM = /^[A-Z][A-Z0-9_]*=[^\n]{0,200}$/;
const PARAMS_MAX = 16;
const SEARCH_MAX = 64;

export class CreateJobDto {
  @ApiProperty({ description: "Lệnh make của danh mục ml/configs/common/server_goals.json mà một máy đang chạy nhận", example: "wake-train" })
  @Matches(GOAL)
  goal!: string;

  @ApiPropertyOptional({
    type: [String],
    maxItems: PARAMS_MAX,
    description: "Tham số TÊN=giá trị, tên chữ hoa; worker truyền thẳng cho make, không qua shell",
    example: ["SET=train.epochs=5", "SRPIPE_CHIP=esp32s3"],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(PARAMS_MAX)
  @Matches(PARAM, { each: true })
  params?: string[];
}

export class ListJobsDto extends OffsetPageDto {
  @ApiPropertyOptional({ maxLength: SEARCH_MAX, description: "Tìm trong tên lệnh, hay đầu mã job", example: "wake" })
  @IsOptional()
  @IsString()
  @MaxLength(SEARCH_MAX)
  search?: string;

  @ApiPropertyOptional({ enum: JobStatus, enumName: "JobStatus", description: "Chỉ job ở trạng thái này", example: "RUNNING" })
  @IsOptional()
  @IsEnum(JobStatus)
  status?: JobStatus;

  @ApiPropertyOptional({ description: "Chỉ job của nhóm lệnh này", example: "wake" })
  @IsOptional()
  @IsString()
  @MaxLength(SEARCH_MAX)
  group?: string;
}

export class JobLogDto {
  @ApiPropertyOptional({ description: "Khúc nhật ký đọc từ đó, bằng next của lần đọc trước; mặc định 0", example: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  from?: number;
}

class JobAuthorView {
  @ApiProperty({ format: "uuid", description: "Mã tài khoản tạo job", example: "5f0c2a7e-1d2b-4c3a-9e8f-1a2b3c4d5e6f" })
  id!: string;

  @ApiProperty({ description: "Tên người tạo", example: "Kỹ sư Một" })
  name!: string;
}

class JobChainView {
  @ApiProperty({ format: "uuid", description: "Mã chuỗi chứa job", example: "7a1b2c3d-4e5f-4a6b-8c9d-0e1f2a3b4c5d" })
  id!: string;

  @ApiProperty({ description: "Tên chuỗi", example: "wake" })
  chain!: string;

  @ApiProperty({ description: "Thứ tự của job trong chuỗi, từ 0", example: 1 })
  step!: number;

  @ApiProperty({ description: "Số bước của chuỗi", example: 4 })
  steps!: number;
}

export class JobView {
  @ApiProperty({ format: "uuid", description: "Mã job", example: "0b8f1c3e-7d2a-4f6b-9a1e-3c5d7e9f1a2b" })
  id!: string;

  @ApiProperty({ description: "Lệnh make", example: "wake-train" })
  goal!: string;

  @ApiProperty({ description: "Nhóm của lệnh trong danh mục", example: "wake" })
  group!: string;

  @ApiProperty({ type: [String], description: "Tham số TÊN=giá trị", example: ["SET=train.epochs=5"] })
  params!: string[];

  @ApiProperty({ description: "Lệnh cần máy có GPU", example: true })
  gpu!: boolean;

  @ApiProperty({ enum: JobStatus, enumName: "JobStatus", description: "Trạng thái", example: "RUNNING" })
  status!: JobStatus;

  @ApiPropertyOptional({ nullable: true, description: "Tiến độ 0..1 khi lệnh báo PROGRESS", example: 0.42 })
  progress!: number | null;

  @ApiPropertyOptional({ nullable: true, description: "Máy chạy job", example: "dev-pc" })
  host!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Commit của repo máy ấy đang chạy", example: "ab46eb05c1d2e3f4" })
  commit!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Mã thoát của make", example: 0 })
  exitCode!: number | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "Vì sao không xong: FAILED, CANCELLED, PARAMS_INVALID, STORE_LOST, WORKER_LOST; bước chuỗi thêm CHAIN_STOPPED, RUN_UNCLEAR",
    example: "WORKER_LOST",
  })
  reason!: string | null;

  @ApiProperty({ description: "Số khúc nhật ký đã có trên MinIO", example: 12 })
  logChunks!: number;

  @ApiProperty({ type: [String], description: "Thư mục run mới dưới ml/artifacts mà job tạo", example: ["wake/runs/20261204_ab46eb0_1f2e3d"] })
  newRuns!: string[];

  @ApiPropertyOptional({ type: JobAuthorView, nullable: true, description: "Người tạo job" })
  createdBy!: JobAuthorView | null;

  @ApiPropertyOptional({ type: JobChainView, nullable: true, description: "Chuỗi chứa job, khi job là một bước của chuỗi" })
  chain!: JobChainView | null;

  @ApiProperty({ format: "date-time", description: "Lúc tạo, giờ UTC", example: "2026-12-04T09:15:42.120Z" })
  createdAt!: string;

  @ApiPropertyOptional({ format: "date-time", nullable: true, description: "Lúc máy nhận job", example: "2026-12-04T09:15:45.000Z" })
  startedAt!: string | null;

  @ApiPropertyOptional({ format: "date-time", nullable: true, description: "Lúc job kết thúc", example: "2026-12-04T10:02:11.000Z" })
  finishedAt!: string | null;

  @ApiPropertyOptional({ format: "date-time", nullable: true, description: "Lần cuối máy báo job còn sống", example: "2026-12-04T09:40:00.000Z" })
  beatAt!: string | null;
}

export class JobPageView {
  @ApiProperty({ type: [JobView], description: "Một trang job, mới nhất trước" })
  rows!: JobView[];

  @ApiProperty({ description: "Số job khớp bộ lọc, dừng ở trần đếm", example: 42 })
  total!: number;

  @ApiProperty({ description: "false khi số đếm đã chạm trần", example: true })
  totalIsExact!: boolean;
}

export class JobCountsView {
  @ApiProperty({ description: "Mọi job", example: 42 })
  all!: number;

  @ApiProperty({ description: "Số job theo từng trạng thái", example: { QUEUED: 1, RUNNING: 1, DONE: 38, FAILED: 2 } })
  byStatus!: Record<string, number>;
}

export class GoalView {
  @ApiProperty({ description: "Lệnh make", example: "wake-train" })
  goal!: string;

  @ApiProperty({ description: "Nhóm trong danh mục", example: "wake" })
  group!: string;

  @ApiProperty({ description: "Mô tả, lấy từ chú thích ## của lệnh trong Makefile", example: "Train the wake model" })
  description!: string;

  @ApiProperty({ description: "Cần máy có GPU", example: true })
  gpu!: boolean;

  @ApiProperty({ type: [String], description: "Tên tham số hay dùng", example: ["SET", "RUN"] })
  params!: string[];

  @ApiProperty({ description: "Lệnh dựng một dataset: chỉ tạo từ trang dataset, worker chép dataset trước khi chạy", example: false })
  dataset!: boolean;

  @ApiProperty({ description: "Lệnh sàng lọc một lần nhập kho: chỉ tạo từ trang Nhập kho, worker giải kho trước khi chạy", example: false })
  import!: boolean;

  @ApiProperty({ type: [String], description: "Máy đang sống chạy được lệnh này", example: ["dev-pc"] })
  workers!: string[];
}

export class WorkerView {
  @ApiProperty({ description: "Tên máy", example: "dev-pc" })
  name!: string;

  @ApiProperty({ description: "Máy có GPU", example: true })
  gpu!: boolean;

  @ApiProperty({ description: "Commit repo máy ấy chạy", example: "ab46eb05c1d2e3f4" })
  commit!: string;

  @ApiProperty({ description: "Số lệnh trong danh mục của máy", example: 56 })
  goals!: number;

  @ApiProperty({ description: "Máy còn báo trong WORKER_LOST_SECONDS vừa qua", example: true })
  live!: boolean;

  @ApiProperty({ format: "date-time", description: "Lần cuối máy báo, giờ UTC", example: "2026-12-04T09:40:00.000Z" })
  beatAt!: string;
}

export class JobMetricsView {
  @ApiProperty({
    type: "array",
    items: { type: "object", additionalProperties: { type: "number" } },
    description: "Mỗi dòng METRIC của nhật ký một hàng, step trước rồi các số đo theo tên; trống khi job chưa báo số đo nào",
    example: [{ step: 500, loss: 0.123, recall: 0.97 }],
  })
  rows!: Record<string, number>[];
}

export class JobLogView {
  @ApiProperty({ description: "Nhật ký từ khúc from, nối liền", example: "epoch 1/5 loss 0.42\n" })
  text!: string;

  @ApiProperty({ description: "from của lần đọc sau", example: 4 })
  next!: number;

  @ApiProperty({ description: "true khi còn khúc chưa đọc ngay bây giờ", example: false })
  more!: boolean;
}
