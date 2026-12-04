import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  ValidateNested,
} from "class-validator";

import { OffsetPageDto } from "../../../common/dto/pagination.dto.js";
import { BATCH_MAX, DEVICE_ID } from "../../devices/dto/device.dto.js";

// The bounds of contracts/schema/command_set.schema.json; the generated schema checks them again before a send.
export const COMMAND_ID = /^[a-z0-9_]{1,32}$/;
const TEXT_MAX = 64;
const COMMANDS_MAX = 64;
const NAME_MAX = 64;
const NOTE_MAX = 200;
const SEARCH_MAX = 64;

export class CommandItemDto {
  @ApiProperty({ description: "Mã lệnh board báo lên khi nghe ra lệnh này: chữ thường, số, gạch dưới", example: "bat_den" })
  @Matches(COMMAND_ID)
  id!: string;

  @ApiProperty({ maxLength: TEXT_MAX, description: "Câu người dùng nói, viết như đọc", example: "bật đèn" })
  @IsString()
  @MinLength(1)
  @MaxLength(TEXT_MAX)
  text!: string;

  @ApiPropertyOptional({ description: "Mã câu board đáp, trong contracts/responses", example: "da_bat_den" })
  @IsOptional()
  @Matches(COMMAND_ID)
  response?: string;
}

export class CreateCommandSetDto {
  @ApiProperty({ maxLength: NAME_MAX, description: "Tên bộ lệnh, không trùng bộ khác", example: "Phòng khách" })
  @IsString()
  @MinLength(1)
  @MaxLength(NAME_MAX)
  name!: string;

  @ApiPropertyOptional({ maxLength: NOTE_MAX, description: "Ghi chú cho người dùng bộ", example: "Đèn và quạt phòng khách" })
  @IsOptional()
  @IsString()
  @MaxLength(NOTE_MAX)
  note?: string;

  @ApiProperty({ type: [CommandItemDto], description: "Các lệnh theo thứ tự, 1 tới 64; không trùng mã, không trùng câu" })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(COMMANDS_MAX)
  @ValidateNested({ each: true })
  @Type(() => CommandItemDto)
  commands!: CommandItemDto[];
}

export class UpdateCommandSetDto {
  @ApiPropertyOptional({ maxLength: NAME_MAX, description: "Tên mới", example: "Phòng khách" })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(NAME_MAX)
  name?: string;

  @ApiPropertyOptional({ maxLength: NOTE_MAX, nullable: true, description: "Ghi chú mới; null bỏ ghi chú", example: "Đèn và quạt" })
  @IsOptional()
  @IsString()
  @MaxLength(NOTE_MAX)
  note?: string | null;

  @ApiPropertyOptional({ type: [CommandItemDto], description: "Toàn bộ các lệnh mới, thay các lệnh cũ" })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(COMMANDS_MAX)
  @ValidateNested({ each: true })
  @Type(() => CommandItemDto)
  commands?: CommandItemDto[];
}

export class ListCommandSetsDto extends OffsetPageDto {
  @ApiPropertyOptional({ maxLength: SEARCH_MAX, description: "Tìm trong tên bộ, không phân biệt dấu", example: "phong khach" })
  @IsOptional()
  @IsString()
  @MaxLength(SEARCH_MAX)
  search?: string;
}

export class SendCommandSetDto {
  @ApiProperty({ type: [String], description: "Mã các board nhận bộ này; board chưa trong sổ bị bỏ qua", example: ["sr-30eda01e4630"] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BATCH_MAX)
  @Matches(DEVICE_ID, { each: true })
  deviceIds!: string[];
}

export class CommandItemView {
  @ApiProperty({ description: "Mã lệnh", example: "bat_den" })
  id!: string;

  @ApiProperty({ description: "Câu người dùng nói", example: "bật đèn" })
  text!: string;

  @ApiPropertyOptional({ nullable: true, description: "Mã câu board đáp", example: "da_bat_den" })
  response!: string | null;
}

export class CommandSetRowView {
  @ApiProperty({ format: "uuid", description: "Mã bộ lệnh", example: "0b8f1c3e-7d2a-4f6b-9a1e-3c5d7e9f1a2b" })
  id!: string;

  @ApiProperty({ description: "Tên bộ lệnh", example: "Phòng khách" })
  name!: string;

  @ApiPropertyOptional({ nullable: true, description: "Ghi chú", example: "Đèn và quạt phòng khách" })
  note!: string | null;

  @ApiProperty({ description: "Số lệnh trong bộ", example: 12 })
  commandCount!: number;

  @ApiProperty({ description: "Số board đang dùng bộ này", example: 3 })
  deviceCount!: number;

  @ApiProperty({ description: "Số board đang dùng bộ này mà chưa nhận bản sửa mới nhất", example: 1 })
  behindCount!: number;

  @ApiProperty({ format: "date-time", description: "Lần sửa cuối, giờ UTC", example: "2026-12-04T09:15:42.120Z" })
  updatedAt!: string;
}

export class CommandSetPageView {
  @ApiProperty({ type: [CommandSetRowView], description: "Các bộ lệnh của trang này" })
  rows!: CommandSetRowView[];

  @ApiProperty({ description: "Số bộ khớp tìm kiếm", example: 4 })
  total!: number;

  @ApiProperty({ description: "false khi số đếm đã chạm trần", example: true })
  totalIsExact!: boolean;
}

export class CommandSetDeviceView {
  @ApiProperty({ description: "Mã board", example: "sr-30eda01e4630" })
  deviceId!: string;

  @ApiPropertyOptional({ nullable: true, description: "Tên board", example: "Phòng khách" })
  name!: string | null;

  @ApiProperty({ description: "Board đang nối broker hay không", example: true })
  online!: boolean;

  @ApiProperty({ description: "Board chưa nhận bản sửa mới nhất của bộ", example: false })
  behind!: boolean;

  @ApiPropertyOptional({ nullable: true, description: "Mã board từ chối bộ đã gửi, kèm mã lệnh nếu có", example: "COMMANDS_INVALID:mo_den" })
  commandsRefusal!: string | null;
}

export class CommandSetView extends CommandSetRowView {
  @ApiProperty({ type: [CommandItemView], description: "Các lệnh theo thứ tự" })
  commands!: CommandItemView[];

  @ApiProperty({ type: [CommandSetDeviceView], description: "Vài board đang dùng bộ, board chưa có bản mới trước" })
  devices!: CommandSetDeviceView[];
}

export class SentView {
  @ApiProperty({ type: [String], description: "Mã các board đã được gửi bộ; board offline nhận khi nối lại", example: ["sr-30eda01e4630"] })
  sent!: string[];
}
