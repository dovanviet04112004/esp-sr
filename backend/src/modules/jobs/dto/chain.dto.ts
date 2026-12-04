import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { JobStatus } from "@prisma/client";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsEnum, IsOptional, IsString, Matches, MaxLength } from "class-validator";

import { OffsetPageDto } from "../../../common/dto/pagination.dto.js";

const CHAIN = /^[a-z][a-z0-9-]{0,63}$/;
// RUN= is the chain's own: the step that makes the run hands it to the steps that take it (KEHOACH 10.9).
const CHAIN_PARAM = /^(?!RUN=)[A-Z][A-Z0-9_]*=[^\n]{0,200}$/;
const PARAMS_MAX = 16;
const VALUES_MAX = 8;
const SEARCH_MAX = 64;

export class CreateChainDto {
  @ApiProperty({ description: "Tên chuỗi trong danh mục ml/configs/common/server_goals.json của một máy đang chạy", example: "wake" })
  @Matches(CHAIN)
  chain!: string;

  @ApiPropertyOptional({
    type: [String],
    maxItems: PARAMS_MAX,
    description: "Tham số TÊN=giá trị cho mọi bước, tên chữ hoa; không có RUN=, vì chuỗi tự chuyển run",
    example: ["SET=train.epochs=5", "ROW=kl"],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(PARAMS_MAX)
  @Matches(CHAIN_PARAM, { each: true })
  params?: string[];
}

export class GiveValuesDto {
  @ApiProperty({
    type: [String],
    minItems: 1,
    maxItems: VALUES_MAX,
    description: "Giá trị TÊN=giá trị cho các bước đang chờ, như hàng int8 ROW= chọn theo số trên tập thu qua board",
    example: ["ROW=kl"],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(VALUES_MAX)
  @Matches(CHAIN_PARAM, { each: true })
  params!: string[];
}

export class ListChainsDto extends OffsetPageDto {
  @ApiPropertyOptional({ maxLength: SEARCH_MAX, description: "Tìm trong tên chuỗi và đường dẫn run", example: "wake" })
  @IsOptional()
  @IsString()
  @MaxLength(SEARCH_MAX)
  search?: string;

  @ApiPropertyOptional({ enum: JobStatus, enumName: "JobStatus", description: "Chỉ chuỗi ở trạng thái này", example: "RUNNING" })
  @IsOptional()
  @IsEnum(JobStatus)
  status?: JobStatus;
}

export class ChainStepRowView {
  @ApiProperty({ description: "Lệnh make của bước", example: "wake-train" })
  goal!: string;

  @ApiProperty({ description: "Bước cần máy có GPU", example: true })
  gpu!: boolean;

  @ApiPropertyOptional({ nullable: true, enum: ["makes", "takes"], description: "makes: bước ra run của chuỗi; takes: bước nhận run ấy qua RUN=", example: "makes" })
  run!: "makes" | "takes" | null;

  @ApiProperty({ type: [String], description: "Tên giá trị người phải chọn trước khi bước chạy", example: ["ROW"] })
  needs!: string[];
}

export class ChainOfferView {
  @ApiProperty({ description: "Tên chuỗi", example: "wake" })
  chain!: string;

  @ApiProperty({ description: "Nhóm trong danh mục", example: "wake" })
  group!: string;

  @ApiProperty({ description: "Mô tả một dòng trong danh mục", example: "Wake from its split to the .espdl of one int8 row" })
  description!: string;

  @ApiProperty({ type: [String], description: "Tên tham số hay dùng", example: ["SET", "ROW"] })
  params!: string[];

  @ApiProperty({ description: "Một bước cần GPU, nên cả chuỗi cần máy có GPU", example: true })
  gpu!: boolean;

  @ApiProperty({ type: [ChainStepRowView], description: "Các bước theo thứ tự" })
  steps!: ChainStepRowView[];

  @ApiProperty({ type: [String], description: "Máy đang sống chạy được cả chuỗi", example: ["dev-pc"] })
  workers!: string[];
}

class ChainAuthorView {
  @ApiProperty({ format: "uuid", description: "Mã tài khoản tạo chuỗi", example: "5f0c2a7e-1d2b-4c3a-9e8f-1a2b3c4d5e6f" })
  id!: string;

  @ApiProperty({ description: "Tên người tạo", example: "Kỹ sư Một" })
  name!: string;
}

export class ChainCurrentView {
  @ApiProperty({ description: "Thứ tự bước, từ 0", example: 1 })
  step!: number;

  @ApiProperty({ description: "Lệnh make của bước", example: "wake-train" })
  goal!: string;

  @ApiProperty({ enum: JobStatus, enumName: "JobStatus", description: "Trạng thái của bước", example: "RUNNING" })
  status!: JobStatus;
}

export class ChainView {
  @ApiProperty({ format: "uuid", description: "Mã chuỗi", example: "7a1b2c3d-4e5f-4a6b-8c9d-0e1f2a3b4c5d" })
  id!: string;

  @ApiProperty({ description: "Tên chuỗi trong danh mục", example: "wake" })
  chain!: string;

  @ApiProperty({ description: "Nhóm trong danh mục", example: "wake" })
  group!: string;

  @ApiProperty({ type: [String], description: "Tham số chung của mọi bước", example: ["ROW=kl"] })
  params!: string[];

  @ApiProperty({ description: "Chuỗi cần máy có GPU", example: true })
  gpu!: boolean;

  @ApiProperty({ enum: JobStatus, enumName: "JobStatus", description: "Trạng thái gộp từ các bước", example: "RUNNING" })
  status!: JobStatus;

  @ApiPropertyOptional({ nullable: true, description: "Máy chạy chuỗi, ghim từ bước đầu", example: "dev-pc" })
  host!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Đường dẫn run bước học tạo ra, trên đĩa của máy ấy", example: "/repo/ml/artifacts/wake/runs/20261204_c70ea94_1f2e3d" })
  run!: string | null;

  @ApiProperty({ description: "Số bước", example: 4 })
  steps!: number;

  @ApiProperty({ description: "Số bước đã xong", example: 1 })
  done!: number;

  @ApiPropertyOptional({ type: ChainCurrentView, nullable: true, description: "Bước đầu tiên chưa xong" })
  current!: ChainCurrentView | null;

  @ApiPropertyOptional({ type: ChainAuthorView, nullable: true, description: "Người tạo chuỗi" })
  createdBy!: ChainAuthorView | null;

  @ApiProperty({ format: "date-time", description: "Lúc tạo, giờ UTC", example: "2026-12-04T09:15:42.120Z" })
  createdAt!: string;

  @ApiPropertyOptional({ format: "date-time", nullable: true, description: "Lúc bước đầu bắt đầu", example: "2026-12-04T09:15:45.000Z" })
  startedAt!: string | null;

  @ApiPropertyOptional({ format: "date-time", nullable: true, description: "Lúc chuỗi kết thúc", example: "2026-12-04T13:02:11.000Z" })
  finishedAt!: string | null;
}

export class ChainStepView {
  @ApiProperty({ format: "uuid", description: "Mã job của bước", example: "0b8f1c3e-7d2a-4f6b-9a1e-3c5d7e9f1a2b" })
  id!: string;

  @ApiProperty({ description: "Thứ tự bước, từ 0", example: 0 })
  step!: number;

  @ApiProperty({ description: "Lệnh make", example: "wake-features" })
  goal!: string;

  @ApiProperty({ description: "Bước cần máy có GPU", example: false })
  gpu!: boolean;

  @ApiProperty({ enum: JobStatus, enumName: "JobStatus", description: "Trạng thái", example: "DONE" })
  status!: JobStatus;

  @ApiProperty({ type: [String], description: "Tham số bước chạy với, kể cả RUN= chuỗi chuyển tới", example: ["RUN=/repo/ml/artifacts/wake/runs/20261204_x"] })
  params!: string[];

  @ApiProperty({ type: [String], description: "Tên giá trị còn chờ người chọn", example: [] })
  needs!: string[];

  @ApiProperty({ description: "Bước ra run của chuỗi", example: false })
  makesRun!: boolean;

  @ApiProperty({ description: "Bước nhận run của chuỗi", example: true })
  takesRun!: boolean;

  @ApiPropertyOptional({ nullable: true, description: "Mã thoát của make", example: 0 })
  exitCode!: number | null;

  @ApiPropertyOptional({ nullable: true, description: "Vì sao không xong: FAILED, CANCELLED, CHAIN_STOPPED, RUN_UNCLEAR, WORKER_LOST", example: null })
  reason!: string | null;

  @ApiPropertyOptional({ format: "date-time", nullable: true, description: "Lúc máy nhận bước", example: "2026-12-04T09:15:45.000Z" })
  startedAt!: string | null;

  @ApiPropertyOptional({ format: "date-time", nullable: true, description: "Lúc bước kết thúc", example: "2026-12-04T09:40:11.000Z" })
  finishedAt!: string | null;
}

export class ChainDetailView extends ChainView {
  @ApiProperty({ type: [ChainStepView], description: "Các bước theo thứ tự" })
  stepRows!: ChainStepView[];

  @ApiPropertyOptional({ format: "uuid", nullable: true, description: "Chuỗi hỏng mà chuỗi này chạy lại từ bước hỏng", example: null })
  retryOfId!: string | null;
}

export class ChainPageView {
  @ApiProperty({ type: [ChainView], description: "Một trang chuỗi, mới nhất trước" })
  rows!: ChainView[];

  @ApiProperty({ description: "Số chuỗi khớp bộ lọc, dừng ở trần đếm", example: 12 })
  total!: number;

  @ApiProperty({ description: "false khi số đếm đã chạm trần", example: true })
  totalIsExact!: boolean;
}
