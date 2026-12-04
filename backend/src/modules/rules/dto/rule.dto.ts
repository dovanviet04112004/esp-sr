import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { RuleAction, RuleScope, RuleTrigger } from "@prisma/client";
import { Transform, Type } from "class-transformer";
import { IsBoolean, IsEnum, IsInt, IsObject, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from "class-validator";

import { OffsetPageDto } from "../../../common/dto/pagination.dto.js";

const NAME_MAX = 80;
const SEARCH_MAX = 64;
const COOLDOWN_MAX_MIN = 10_080;
const ID_EXAMPLE = "7a9c1e3f-5b7d-4f9a-8c2e-4f6a8c0e2b4d";

const squeezed = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim().replace(/\s+/g, " ") : value);

export class ListRulesDto extends OffsetPageDto {
  @ApiPropertyOptional({ maxLength: SEARCH_MAX, description: "Tìm trong tên luật, không phân biệt dấu", example: "kho" })
  @IsOptional()
  @IsString()
  @MaxLength(SEARCH_MAX)
  search?: string;
}

export class CreateRuleDto {
  @ApiProperty({ maxLength: NAME_MAX, description: "Tên luật, như người đặt gọi nó", example: "Board kho mất kết nối" })
  @Transform(squeezed)
  @IsString()
  @Matches(/\S/, { message: "name holds a word" })
  @MaxLength(NAME_MAX)
  name!: string;

  @ApiProperty({
    enum: RuleScope,
    enumName: "RuleScope",
    description: "ALL: mọi board; GROUP: một nhóm board (hai phạm vi này chỉ ADMIN, ENGINEER); OWNER: board của một người; DEVICE: một board",
    example: "DEVICE",
  })
  @IsEnum(RuleScope)
  scope!: RuleScope;

  @ApiPropertyOptional({ format: "uuid", description: "Với GROUP: mã nhóm board", example: ID_EXAMPLE })
  @IsOptional()
  @IsUUID()
  groupId?: string;

  @ApiPropertyOptional({ format: "uuid", description: "Với OWNER: người có các board ấy; USER luôn là chính mình", example: ID_EXAMPLE })
  @IsOptional()
  @IsUUID()
  ownerId?: string;

  @ApiPropertyOptional({ description: "Với DEVICE: mã board", example: "sr-30eda01e4630" })
  @IsOptional()
  @Matches(/^[A-Za-z0-9_-]{4,32}$/)
  deviceId?: string;

  @ApiProperty({ enum: RuleTrigger, enumName: "RuleTrigger", description: "Loại kích hoạt (KẾ HOẠCH §10.11)", example: "DEVICE_OFFLINE" })
  @IsEnum(RuleTrigger)
  trigger!: RuleTrigger;

  @ApiProperty({
    type: "object",
    additionalProperties: true,
    description: "Tham số của đúng loại kích hoạt, như minutes của DEVICE_OFFLINE hay className, minScore của DETECTION; sai thì PARAMS_INVALID",
    example: { minutes: 10 },
  })
  @IsObject()
  params!: Record<string, unknown>;

  @ApiProperty({ enum: RuleAction, enumName: "RuleAction", description: "NOTIFY báo cho người đặt; TODO tạo việc cần làm; CAPTURE gửi lệnh chụp, chỉ ADMIN", example: "NOTIFY" })
  @IsEnum(RuleAction)
  action!: RuleAction;

  @ApiProperty({ minimum: 1, maximum: COOLDOWN_MAX_MIN, description: "Nguội, phút: một luật và một đối tượng bắn nhiều nhất một lần trong khoảng này", example: 60 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(COOLDOWN_MAX_MIN)
  cooldownMin!: number;
}

export class UpdateRuleDto {
  @ApiPropertyOptional({ maxLength: NAME_MAX, description: "Tên mới", example: "Board kho mất kết nối lâu" })
  @IsOptional()
  @Transform(squeezed)
  @IsString()
  @Matches(/\S/, { message: "name holds a word" })
  @MaxLength(NAME_MAX)
  name?: string;

  @ApiPropertyOptional({ description: "false tắt luật: không xét nữa, lịch sử bắn giữ nguyên", example: false })
  @IsOptional()
  @IsBoolean()
  active?: boolean;

  @ApiPropertyOptional({ type: "object", additionalProperties: true, description: "Tham số mới của cùng loại kích hoạt", example: { minutes: 30 } })
  @IsOptional()
  @IsObject()
  params?: Record<string, unknown>;

  @ApiPropertyOptional({ enum: RuleAction, enumName: "RuleAction", description: "Hành động mới; CAPTURE chỉ ADMIN", example: "TODO" })
  @IsOptional()
  @IsEnum(RuleAction)
  action?: RuleAction;

  @ApiPropertyOptional({ minimum: 1, maximum: COOLDOWN_MAX_MIN, description: "Nguội mới, phút", example: 120 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(COOLDOWN_MAX_MIN)
  cooldownMin?: number;
}

export class RulePersonView {
  @ApiProperty({ format: "uuid", description: "Mã tài khoản", example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ description: "Tên", example: "Nguyễn Văn An" })
  name!: string;
}

export class RuleGroupView {
  @ApiProperty({ format: "uuid", description: "Mã nhóm", example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ description: "Tên nhóm", example: "Kho phía sau" })
  name!: string;
}

export class RuleFireView {
  @ApiProperty({ description: "Đối tượng: mã board, job, hàng mẫu hay board trong một ngày", example: "sr-30eda01e4630" })
  subject!: string;

  @ApiPropertyOptional({ nullable: true, description: "Board của lần bắn", example: "sr-30eda01e4630" })
  deviceId!: string | null;

  @ApiProperty({ type: "object", additionalProperties: true, description: "Các số đã làm luật bắn", example: { minutes: 10 } })
  detail!: Record<string, unknown>;

  @ApiProperty({ format: "date-time", description: "Lúc bắn, giờ UTC", example: "2026-12-05T08:00:00.000Z" })
  firedAt!: string;
}

export class RuleView {
  @ApiProperty({ format: "uuid", description: "Mã luật", example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ description: "Tên luật", example: "Board kho mất kết nối" })
  name!: string;

  @ApiProperty({ description: "Luật đang được xét", example: true })
  active!: boolean;

  @ApiProperty({ enum: RuleScope, enumName: "RuleScope", description: "Phạm vi", example: "DEVICE" })
  scope!: RuleScope;

  @ApiPropertyOptional({ type: RuleGroupView, nullable: true, description: "Với GROUP: nhóm board" })
  group!: RuleGroupView | null;

  @ApiPropertyOptional({ type: RulePersonView, nullable: true, description: "Với OWNER: người có các board" })
  owner!: RulePersonView | null;

  @ApiPropertyOptional({ nullable: true, description: "Với DEVICE: mã board", example: "sr-30eda01e4630" })
  deviceId!: string | null;

  @ApiProperty({ enum: RuleTrigger, enumName: "RuleTrigger", description: "Loại kích hoạt", example: "DEVICE_OFFLINE" })
  trigger!: RuleTrigger;

  @ApiProperty({ type: "object", additionalProperties: true, description: "Tham số của loại kích hoạt", example: { minutes: 10 } })
  params!: Record<string, unknown>;

  @ApiProperty({ enum: RuleAction, enumName: "RuleAction", description: "Hành động", example: "NOTIFY" })
  action!: RuleAction;

  @ApiProperty({ description: "Nguội, phút", example: 60 })
  cooldownMin!: number;

  @ApiProperty({ type: RulePersonView, description: "Người đặt luật, cũng là người nhận thông báo" })
  createdBy!: RulePersonView;

  @ApiProperty({ format: "date-time", description: "Lúc đặt, giờ UTC", example: "2026-12-05T07:00:00.000Z" })
  createdAt!: string;

  @ApiPropertyOptional({ format: "date-time", nullable: true, description: "Lần bắn gần nhất; null khi chưa bắn", example: null })
  lastFiredAt!: string | null;
}

export class RuleDetailView extends RuleView {
  @ApiProperty({ type: [RuleFireView], description: "Các lần bắn gần nhất, mới trước, tối đa 20" })
  fires!: RuleFireView[];
}

export class RulePageView {
  @ApiProperty({ type: [RuleView], description: "Các luật của trang, mới trước" })
  rows!: RuleView[];

  @ApiProperty({ description: "Số luật khớp", example: 4 })
  total!: number;
}
