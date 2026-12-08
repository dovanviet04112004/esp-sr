import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { PhraseKind } from "@prisma/client";
import { Transform } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsEnum, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength } from "class-validator";

import { BATCH_MAX } from "../../../common/dto/batch.dto.js";
import { OffsetPageDto } from "../../../common/dto/pagination.dto.js";

const SEARCH_MAX = 64;
// The longest phrase a speaker reads in one breath, as a command set's command is held.
export const PHRASE_TEXT_MAX = 120;
// A command id as contracts/schema/command_set.schema.json allows one.
export const COMMAND_ID = /^[a-z0-9_]{1,32}$/;
const ID_EXAMPLE = "4b1c2d3e-5f60-4718-9a2b-3c4d5e6f7a8b";

export const PHRASE_SORTS = ["text", "fewest"] as const;
export type PhraseSort = (typeof PHRASE_SORTS)[number];

const squeezed = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim().replace(/\s+/g, " ") : value);
const asFlag = ({ value }: { value: unknown }) => (value === "true" ? true : value === "false" ? false : value);

export class ListPhrasesDto extends OffsetPageDto {
  @ApiPropertyOptional({ maxLength: SEARCH_MAX, description: "Tìm trong chữ của câu và mã lệnh, không phân biệt dấu", example: "bat den" })
  @IsOptional()
  @IsString()
  @MaxLength(SEARCH_MAX)
  search?: string;

  @ApiPropertyOptional({ enum: PhraseKind, enumName: "PhraseKind", description: "WAKE: câu đánh thức; WAKE_NEAR: câu gần giống câu đánh thức mà board không được thức; COMMAND: câu lệnh", example: "COMMAND" })
  @IsOptional()
  @IsEnum(PhraseKind)
  kind?: PhraseKind;

  @ApiPropertyOptional({ description: "true: chỉ câu còn dùng; false: chỉ câu đã tắt; trống: mọi câu", example: true })
  @IsOptional()
  @Transform(asFlag)
  @IsBoolean()
  active?: boolean;

  @ApiPropertyOptional({ enum: PHRASE_SORTS, description: "text: theo loại rồi theo chữ (mặc định); fewest: câu ít mẫu được nhận trước", example: "fewest" })
  @IsOptional()
  @IsIn(PHRASE_SORTS)
  sort?: PhraseSort;

  @ApiPropertyOptional({ format: "uuid", description: "Chỉ câu gần giống của câu đánh thức này", example: ID_EXAMPLE })
  @IsOptional()
  @IsUUID()
  wakeId?: string;
}

export class CreatePhraseDto {
  @ApiProperty({ maxLength: PHRASE_TEXT_MAX, description: "Chữ người nói được nhắc đọc, như trên màn thu", example: "bật đèn phòng khách" })
  @Transform(squeezed)
  @IsString()
  @Matches(/\S/, { message: "text holds a word" })
  @MaxLength(PHRASE_TEXT_MAX)
  text!: string;

  @ApiProperty({ enum: PhraseKind, enumName: "PhraseKind", description: "WAKE: câu đánh thức; WAKE_NEAR: câu gần giống câu đánh thức mà board không được thức; COMMAND: câu lệnh", example: "COMMAND" })
  @IsEnum(PhraseKind)
  kind!: PhraseKind;

  @ApiPropertyOptional({ description: "Mã lệnh của câu COMMAND, như bộ lệnh đặt; câu WAKE, WAKE_NEAR không có", example: "bat_den" })
  @IsOptional()
  @Matches(COMMAND_ID)
  commandId?: string;

  @ApiPropertyOptional({ format: "uuid", description: "Câu WAKE mà câu WAKE_NEAR gần giống: bắt buộc với WAKE_NEAR, không có với loại khác", example: ID_EXAMPLE })
  @IsOptional()
  @IsUUID()
  wakeId?: string;
}

export class UpdatePhraseDto {
  @ApiPropertyOptional({ maxLength: PHRASE_TEXT_MAX, description: "Chữ mới; câu đã có mẫu thì không đổi chữ được", example: "bật đèn" })
  @IsOptional()
  @Transform(squeezed)
  @IsString()
  @Matches(/\S/, { message: "text holds a word" })
  @MaxLength(PHRASE_TEXT_MAX)
  text?: string;

  @ApiPropertyOptional({ nullable: true, description: "Mã lệnh mới; null bỏ mã", example: "bat_den" })
  @IsOptional()
  @Matches(COMMAND_ID)
  commandId?: string | null;

  @ApiPropertyOptional({ description: "false tắt câu: không còn được nhắc trong phiên mới, mẫu cũ giữ nhãn", example: false })
  @IsOptional()
  @IsBoolean()
  active?: boolean;

  @ApiPropertyOptional({ format: "uuid", description: "Chuyển câu WAKE_NEAR sang câu đánh thức khác; loại khác không có", example: ID_EXAMPLE })
  @IsOptional()
  @IsUUID()
  wakeId?: string;
}

export class CreateManyPhrasesDto {
  @ApiProperty({ type: [String], description: `Các câu, mỗi phần tử một câu như dán mỗi dòng một câu; dòng trống bỏ qua, tới ${BATCH_MAX} câu`, example: ["bật quạt", "tắt quạt"] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BATCH_MAX)
  @IsString({ each: true })
  @MaxLength(PHRASE_TEXT_MAX, { each: true })
  texts!: string[];

  @ApiProperty({ enum: PhraseKind, enumName: "PhraseKind", description: "Loại của mọi câu trong lô", example: "COMMAND" })
  @IsEnum(PhraseKind)
  kind!: PhraseKind;

  @ApiPropertyOptional({ format: "uuid", description: "Câu WAKE mà mọi câu WAKE_NEAR của lô gần giống: bắt buộc với WAKE_NEAR, không có với loại khác", example: ID_EXAMPLE })
  @IsOptional()
  @IsUUID()
  wakeId?: string;
}

export class ImportPhrasesDto {
  @ApiProperty({ format: "uuid", description: "Mã bộ lệnh lấy câu lệnh từ đó", example: ID_EXAMPLE })
  @IsUUID()
  commandSetId!: string;
}

export class PhraseWakeView {
  @ApiProperty({ format: "uuid", description: "Mã câu đánh thức", example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ description: "Chữ của câu đánh thức", example: "vừng ơi" })
  text!: string;
}

export class PhraseView {
  @ApiProperty({ format: "uuid", description: "Mã câu", example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ description: "Chữ của câu", example: "bật đèn phòng khách" })
  text!: string;

  @ApiProperty({ enum: PhraseKind, enumName: "PhraseKind", description: "Loại câu", example: "COMMAND" })
  kind!: PhraseKind;

  @ApiPropertyOptional({ nullable: true, description: "Mã lệnh của câu COMMAND", example: "bat_den" })
  commandId!: string | null;

  @ApiPropertyOptional({ type: () => PhraseWakeView, nullable: true, description: "Câu đánh thức mà câu WAKE_NEAR gần giống; trống với loại khác" })
  wake!: PhraseWakeView | null;

  @ApiProperty({ description: "Với câu WAKE: số câu gần giống móc vào nó; loại khác là 0", example: 17 })
  near!: number;

  @ApiProperty({ description: "Câu còn được nhắc trong phiên thu mới", example: true })
  active!: boolean;

  @ApiProperty({ description: "Số mẫu đã thu của câu", example: 12 })
  samples!: number;

  @ApiProperty({ description: "Số mẫu được nhận của câu", example: 9 })
  accepted!: number;

  @ApiProperty({ format: "date-time", description: "Lúc thêm câu, giờ UTC", example: "2026-12-05T02:15:00.000Z" })
  createdAt!: string;
}

export class PhrasePageView {
  @ApiProperty({ type: [PhraseView], description: "Các câu của trang, theo loại rồi theo chữ" })
  rows!: PhraseView[];

  @ApiProperty({ description: "Số câu khớp bộ lọc", example: 14 })
  total!: number;
}

export class PhraseCountsView {
  @ApiProperty({ description: "Mọi câu", example: 14 })
  all!: number;

  @ApiProperty({ description: "Câu đánh thức", example: 2 })
  WAKE!: number;

  @ApiProperty({ description: "Câu gần giống câu đánh thức, mẫu âm của wake", example: 18 })
  WAKE_NEAR!: number;

  @ApiProperty({ description: "Câu lệnh", example: 12 })
  COMMAND!: number;

  @ApiProperty({ description: "Câu còn dùng", example: 13 })
  active!: number;

  @ApiProperty({ description: "Câu đã tắt", example: 1 })
  inactive!: number;
}

export class ImportedPhrasesView {
  @ApiProperty({ description: "Số câu mới thêm", example: 8 })
  added!: number;

  @ApiProperty({ description: "Số câu đã có, giữ nguyên", example: 4 })
  kept!: number;
}
