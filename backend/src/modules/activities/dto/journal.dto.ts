import { ApiProperty, ApiPropertyOptional, IntersectionType } from "@nestjs/swagger";
import { ActionKind, EntryState } from "@prisma/client";
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsEnum, IsOptional, IsString, IsUUID, Matches, MaxLength } from "class-validator";

import { BATCH_MAX } from "../../../common/dto/batch.dto.js";
import { CursorPageDto } from "../../../common/dto/pagination.dto.js";
import { CaptureBoardCountView, CaptureDetailView, CaptureDeviceView } from "../../captures/dto/capture.dto.js";
import { DEVICE_ID } from "../../devices/dto/device.dto.js";
import { ActivityObjectView } from "./activity.dto.js";

const SEARCH_MAX = 64;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const ACTIVITY_KEY = /^[a-z0-9_]{1,32}$/;
const CAPTURE_EXAMPLE = "0b8f1c3e-7d2a-4f6b-9a1e-3c5d7e9f1a2b";
const ENTRY_EXAMPLE = "7c9e6679-7425-40de-944b-e07fc1f90ae7";

export class EntryFilterDto {
  @ApiPropertyOptional({
    maxLength: SEARCH_MAX,
    description: "Tìm trong tên loại việc, chữ của ghi chú, tên và mã board; không phân biệt dấu",
    example: "bon phan",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SEARCH_MAX)
  search?: string;

  @ApiPropertyOptional({ description: "Chỉ lượt của loại việc có mã này", example: "bon_phan" })
  @IsOptional()
  @Matches(ACTIVITY_KEY)
  activity?: string;

  @ApiPropertyOptional({
    enum: EntryState,
    enumName: "EntryState",
    description: "OPEN: chưa có bản ghi đóng lượt; DONE: làm xong; STOPPED: người nói dừng lại; TIMEOUT: máy chờ lâu không ai chụp",
    example: "DONE",
  })
  @IsOptional()
  @IsEnum(EntryState)
  state?: EntryState;

  @ApiPropertyOptional({ description: "Chỉ lượt của board này", example: "sr-30eda01e4630" })
  @IsOptional()
  @Matches(DEVICE_ID)
  deviceId?: string;

  @ApiPropertyOptional({ description: "Ngày đầu, theo múi giờ của hệ, đọc trên giờ chụp ảnh đầu của lượt", example: "2026-12-01" })
  @IsOptional()
  @Matches(ISO_DAY)
  from?: string;

  @ApiPropertyOptional({ description: "Ngày cuối, tính cả ngày ấy", example: "2026-12-17" })
  @IsOptional()
  @Matches(ISO_DAY)
  to?: string;
}

export class ListEntriesDto extends IntersectionType(CursorPageDto, EntryFilterDto) {}

export class AssignCapturesDto {
  @ApiProperty({ type: [String], description: "Mã các lần chụp, tối đa 500; của cùng một board thì vào chung một lượt", example: [CAPTURE_EXAMPLE] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BATCH_MAX)
  @ArrayUnique()
  @IsUUID("all", { each: true })
  captureIds!: string[];

  @ApiProperty({ format: "uuid", description: "Loại việc gắn vào (GET /activities/options)", example: "5d2c7b1a-3e4f-4a6b-8c9d-1e2f3a4b5c6d" })
  @IsUUID()
  activityId!: string;
}

export class UpdateEntryDto {
  @ApiProperty({ format: "uuid", description: "Loại việc đúng của lượt này", example: "5d2c7b1a-3e4f-4a6b-8c9d-1e2f3a4b5c6d" })
  @IsUUID()
  activityId!: string;
}

export class UnassignCapturesDto {
  @ApiProperty({ type: [String], description: "Mã các lần chụp cần bỏ gắn, tối đa 500", example: [CAPTURE_EXAMPLE] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BATCH_MAX)
  @ArrayUnique()
  @IsUUID("all", { each: true })
  captureIds!: string[];
}

export class AssignedView {
  @ApiProperty({ type: [String], description: "Mã các lượt vừa lập", example: [ENTRY_EXAMPLE] })
  entryIds!: string[];

  @ApiProperty({ description: "Số lần chụp đã gắn", example: 3 })
  captures!: number;

  @ApiProperty({ description: "Số lần chụp bỏ qua: ngoài phạm vi, đã mất, hay thuộc lượt board dẫn", example: 0 })
  skipped!: number;
}

export class UnassignedView {
  @ApiProperty({ description: "Số lần chụp đã bỏ gắn", example: 1 })
  captures!: number;

  @ApiProperty({ description: "Số lần chụp bỏ qua: ngoài phạm vi, chưa gắn, hay thuộc lượt board dẫn", example: 0 })
  skipped!: number;
}

export class EntryActionView {
  @ApiProperty({ enum: ActionKind, enumName: "ActionKind", description: "PHOTO: chụp ảnh; NOTE: ghi chú bằng lời", example: "PHOTO" })
  kind!: ActionKind;

  @ApiProperty({ type: [ActivityObjectView], description: "Vật ảnh này đòi lúc ấy; trống là không đòi" })
  objects!: ActivityObjectView[];

  @ApiProperty({ description: "Đã làm xong: có ảnh đạt, hay có lời ghi chú; false khi bỏ qua, dừng giữa chừng hay chưa ảnh nào đạt", example: true })
  ok!: boolean;

  @ApiProperty({ description: "Đã chụp hay ghi bao nhiêu lần", example: 2 })
  tries!: number;

  @ApiPropertyOptional({ nullable: true, description: "Mã lần chụp đã đáp được, hay lần cuối khi chưa lần nào đạt; null khi chưa làm", example: CAPTURE_EXAMPLE })
  captureId!: string | null;
}

export class EntryView {
  @ApiProperty({ format: "uuid", description: "Mã lượt làm việc", example: ENTRY_EXAMPLE })
  id!: string;

  @ApiPropertyOptional({ nullable: true, description: "Loại việc; null khi loại ấy đã xoá", example: "5d2c7b1a-3e4f-4a6b-8c9d-1e2f3a4b5c6d" })
  activityId!: string | null;

  @ApiProperty({ description: "Tên loại việc lúc làm", example: "Bón phân" })
  name!: string;

  @ApiProperty({ enum: EntryState, enumName: "EntryState", description: "Lượt đã đóng thế nào; OPEN là chưa có bản ghi đóng lượt", example: "DONE" })
  state!: EntryState;

  @ApiProperty({ description: "true khi board dẫn; false khi người gắn các lần chụp lại", example: true })
  guided!: boolean;

  @ApiProperty({ description: "Loại việc do người gắn hay đổi sau, không phải do board nghe", example: false })
  corrected!: boolean;

  @ApiProperty({ format: "date-time", description: "Giờ chụp ảnh đầu của lượt", example: "2026-12-17T08:26:29.500Z" })
  startedAt!: string;

  @ApiProperty({ type: CaptureDeviceView, description: "Board đã ghi" })
  device!: CaptureDeviceView;

  @ApiProperty({ type: [EntryActionView], description: "Từng hành động của việc lúc ấy, theo thứ tự, và lần chụp nào đáp được" })
  actions!: EntryActionView[];

  @ApiProperty({ type: [CaptureDetailView], description: "Mọi lần chụp của lượt theo thứ tự thời gian, kể cả lần chưa đạt và lời ghi chú" })
  captures!: CaptureDetailView[];
}

export class EntryPageView {
  @ApiProperty({ type: [EntryView], description: "Một trang lượt làm việc, mới trước" })
  rows!: EntryView[];

  @ApiProperty({ description: "Số lượt khớp bộ lọc", example: 16 })
  total!: number;

  @ApiProperty({ description: "false khi đếm dừng ở trần và tổng thật lớn hơn", example: true })
  totalIsExact!: boolean;

  @ApiPropertyOptional({ nullable: true, description: "Con trỏ của trang sau; null khi hết", example: null })
  next!: string | null;
}

export class EntryStateCountsView {
  @ApiProperty({ description: "Số lượt chưa đóng", example: 1 })
  OPEN!: number;

  @ApiProperty({ description: "Số lượt làm xong", example: 12 })
  DONE!: number;

  @ApiProperty({ description: "Số lượt dừng giữa chừng", example: 2 })
  STOPPED!: number;

  @ApiProperty({ description: "Số lượt máy tự đóng vì chờ lâu", example: 1 })
  TIMEOUT!: number;
}

export class EntryActivityCountView {
  @ApiProperty({ description: "Mã việc", example: "bon_phan" })
  key!: string;

  @ApiProperty({ description: "Tên của lượt mới nhất mang mã ấy", example: "Bón phân" })
  name!: string;

  @ApiProperty({ description: "Số lượt", example: 9 })
  count!: number;
}

export class EntryCountsView {
  @ApiProperty({ description: "Số lượt khớp mọi bộ lọc", example: 16 })
  total!: number;

  @ApiProperty({ type: EntryStateCountsView, description: "Số lượt theo trạng thái, theo các bộ lọc khác" })
  states!: EntryStateCountsView;

  @ApiProperty({ type: [EntryActivityCountView], description: "Số lượt theo loại việc, theo các bộ lọc khác, nhiều trước" })
  activities!: EntryActivityCountView[];

  @ApiProperty({ type: [CaptureBoardCountView], description: "Số lượt theo board, theo các bộ lọc khác, nhiều trước" })
  devices!: CaptureBoardCountView[];

  @ApiProperty({ description: "Số lần chụp của người gọi chưa gắn vào việc nào", example: 6 })
  loose!: number;
}
