import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { CommandSetKind, PhraseKind } from "@prisma/client";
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

/** The setId that asks for the commands no set has any more. */
export const NO_SET = "none";
const SET_FILTER = /^(none|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

export const PHRASE_SORTS = ["text", "fewest"] as const;
// The kinds made one at a time; passages change together, in order, through PUT /phrases/passages (KEHOACH 10.18).
export const KINDS_BY_HAND = ["WAKE", "WAKE_NEAR", "COMMAND"] as const;
export type PhraseSort = (typeof PHRASE_SORTS)[number];

const squeezed = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim().replace(/\s+/g, " ") : value);
const asFlag = ({ value }: { value: unknown }) => (value === "true" ? true : value === "false" ? false : value);

export class ListPhrasesDto extends OffsetPageDto {
  @ApiPropertyOptional({ maxLength: SEARCH_MAX, description: "Tìm trong chữ của câu và mã lệnh, không phân biệt dấu", example: "bat den" })
  @IsOptional()
  @IsString()
  @MaxLength(SEARCH_MAX)
  search?: string;

  @ApiPropertyOptional({ enum: PhraseKind, enumName: "PhraseKind", description: "WAKE: câu đánh thức; WAKE_NEAR: câu gần giống câu đánh thức mà board không được thức; COMMAND: câu lệnh; PASSAGE: đoạn văn đăng ký giọng. Không lọc thì không có PASSAGE", example: "COMMAND" })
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

  @ApiPropertyOptional({ description: "Chỉ câu lệnh của bộ lệnh này; none: câu lệnh không bộ nào dùng", example: "0b8f1c3e-7d2a-4f6b-9a1e-3c5d7e9f1a2b" })
  @IsOptional()
  @Matches(SET_FILTER)
  setId?: string;
}

export class CreatePhraseDto {
  @ApiProperty({ maxLength: PHRASE_TEXT_MAX, description: "Chữ người nói được nhắc đọc, như trên màn thu", example: "bật đèn phòng khách" })
  @Transform(squeezed)
  @IsString()
  @Matches(/\S/, { message: "text holds a word" })
  @MaxLength(PHRASE_TEXT_MAX)
  text!: string;

  @ApiProperty({ enum: KINDS_BY_HAND, description: "WAKE: câu đánh thức; WAKE_NEAR: câu gần giống câu đánh thức mà board không được thức; COMMAND: câu lệnh", example: "COMMAND" })
  @IsIn(KINDS_BY_HAND)
  kind!: (typeof KINDS_BY_HAND)[number];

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

  @ApiProperty({ enum: KINDS_BY_HAND, description: "Loại của mọi câu trong lô", example: "COMMAND" })
  @IsIn(KINDS_BY_HAND)
  kind!: (typeof KINDS_BY_HAND)[number];

  @ApiPropertyOptional({ format: "uuid", description: "Câu WAKE mà mọi câu WAKE_NEAR của lô gần giống: bắt buộc với WAKE_NEAR, không có với loại khác", example: ID_EXAMPLE })
  @IsOptional()
  @IsUUID()
  wakeId?: string;
}

export class PhraseWakeView {
  @ApiProperty({ format: "uuid", description: "Mã câu đánh thức", example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ description: "Chữ của câu đánh thức", example: "vừng ơi" })
  text!: string;
}

export class PhraseSetView {
  @ApiProperty({ format: "uuid", description: "Mã bộ lệnh", example: "0b8f1c3e-7d2a-4f6b-9a1e-3c5d7e9f1a2b" })
  id!: string;

  @ApiProperty({ description: "Tên bộ lệnh", example: "Nhật ký" })
  name!: string;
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

  @ApiProperty({ description: "Với câu WAKE: số câu gần giống đang dùng của nó; loại khác là 0", example: 17 })
  near!: number;

  @ApiProperty({ type: [PhraseSetView], description: "Với câu COMMAND: các bộ lệnh mà board nghe câu này; trống là không bộ nào dùng" })
  sets!: PhraseSetView[];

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

export class PhraseSetCountView extends PhraseSetView {
  @ApiProperty({ description: "Số câu board nghe khi dùng bộ này", example: 11 })
  count!: number;
}

export class PhraseCountsView {
  @ApiProperty({ description: "Số câu cần thu: từ đánh thức đang dùng và câu lệnh của mọi bộ", example: 41 })
  toRecord!: number;

  @ApiProperty({ description: "Số từ đánh thức đang dùng", example: 2 })
  wakes!: number;

  @ApiProperty({ description: "Số câu lệnh nằm trong ít nhất một bộ", example: 39 })
  commands!: number;

  @ApiProperty({ description: "Số câu lệnh không bộ nào dùng nữa", example: 0 })
  unused!: number;

  @ApiProperty({ type: [PhraseSetCountView], description: "Số câu của từng bộ, theo tên bộ" })
  sets!: PhraseSetCountView[];
}

export class PhraseChoiceView {
  @ApiProperty({ format: "uuid", description: "Mã câu", example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ description: "Chữ của câu", example: "bón phân" })
  text!: string;

  @ApiProperty({ description: "Với từ đánh thức: số câu gần giống đang dùng, tự đi cùng việc thu có nó; câu lệnh là 0", example: 17 })
  near!: number;

  @ApiProperty({ description: "Số mẫu được nhận của câu", example: 9 })
  accepted!: number;
}

export class PhraseChoiceSetView extends PhraseSetView {
  @ApiProperty({ enum: CommandSetKind, enumName: "CommandSetKind", description: "COMMANDS: lệnh làm ngay; ACTIVITIES: loại việc", example: "ACTIVITIES" })
  kind!: CommandSetKind;

  @ApiProperty({ type: [PhraseChoiceView], description: "Các câu board nghe khi dùng bộ này, theo thứ tự của bộ; câu ở hai bộ mang cùng mã" })
  phrases!: PhraseChoiceView[];
}

export class PhraseChoicesView {
  @ApiProperty({ type: [PhraseChoiceView], description: "Các từ đánh thức đang dùng" })
  wakes!: PhraseChoiceView[];

  @ApiProperty({ type: [PhraseChoiceSetView], description: "Các bộ lệnh, theo tên" })
  sets!: PhraseChoiceSetView[];
}

export class AddedPhrasesView {
  @ApiProperty({ description: "Số câu mới thêm", example: 8 })
  added!: number;

  @ApiProperty({ description: "Số câu đã có, giữ nguyên", example: 4 })
  kept!: number;
}
