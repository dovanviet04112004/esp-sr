import { ApiProperty, ApiPropertyOptional, IntersectionType } from "@nestjs/swagger";
import { PhraseKind, SampleSource, SampleStatus, SampleStyle } from "@prisma/client";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsEnum, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength } from "class-validator";

import { OffsetPageDto } from "../../../common/dto/pagination.dto.js";
import { BATCH_MAX, DEVICE_ID } from "../../devices/dto/device.dto.js";
import { TranscriptView } from "../../captures/dto/capture.dto.js";

const SEARCH_MAX = 64;
const ID_EXAMPLE = "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a";

export const REVIEW_DECISIONS = ["ACCEPT", "REJECT"] as const;
export type ReviewDecision = (typeof REVIEW_DECISIONS)[number];

export class SampleFilterDto {
  @ApiPropertyOptional({ maxLength: SEARCH_MAX, description: "Tìm trong chữ của câu, mã và tên người nói, không phân biệt dấu", example: "bat den" })
  @IsOptional()
  @IsString()
  @MaxLength(SEARCH_MAX)
  search?: string;

  @ApiPropertyOptional({ format: "uuid", description: "Chỉ mẫu của người nói này", example: ID_EXAMPLE })
  @IsOptional()
  @IsUUID()
  speakerId?: string;

  @ApiPropertyOptional({ format: "uuid", description: "Chỉ mẫu của câu này", example: ID_EXAMPLE })
  @IsOptional()
  @IsUUID()
  phraseId?: string;

  @ApiPropertyOptional({ format: "uuid", description: "Chỉ mẫu của phiên thu này", example: ID_EXAMPLE })
  @IsOptional()
  @IsUUID()
  sessionId?: string;

  @ApiPropertyOptional({ enum: SampleStyle, enumName: "SampleStyle", description: "Chỉ mẫu đọc theo kiểu này", example: "FAR" })
  @IsOptional()
  @IsEnum(SampleStyle)
  style?: SampleStyle;

  @ApiPropertyOptional({ enum: SampleSource, enumName: "SampleSource", description: "Chỉ mẫu từ nguồn này: BOARD, BROWSER, IMPORT", example: "BROWSER" })
  @IsOptional()
  @IsEnum(SampleSource)
  source?: SampleSource;

  @ApiPropertyOptional({ description: "Chỉ mẫu thu qua board này", example: "sr-30eda01e4630" })
  @IsOptional()
  @Matches(DEVICE_ID)
  deviceId?: string;
}

export class ListSamplesDto extends IntersectionType(OffsetPageDto, SampleFilterDto) {
  @ApiPropertyOptional({ enum: SampleStatus, enumName: "SampleStatus", description: "Chỉ mẫu ở trạng thái này", example: "REVIEW" })
  @IsOptional()
  @IsEnum(SampleStatus)
  status?: SampleStatus;
}

export class ReviewSamplesDto {
  @ApiProperty({ type: [String], description: `Mã các mẫu, tối đa ${BATCH_MAX} một lô`, example: [ID_EXAMPLE] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BATCH_MAX)
  @IsUUID("all", { each: true })
  ids!: string[];

  @ApiProperty({ enum: REVIEW_DECISIONS, description: "ACCEPT nhận mẫu, REJECT bỏ mẫu với lý do PERSON", example: "ACCEPT" })
  @IsIn(REVIEW_DECISIONS)
  decision!: ReviewDecision;
}

export class SampleMediaDto {
  @ApiProperty({ description: "Hạn của đường, giờ Unix tính bằng giây", example: 1796360400 })
  @Matches(/^\d{1,12}$/)
  exp!: string;

  @ApiProperty({ description: "Chữ ký HMAC của đường và hạn, base64url", example: "Qm9hcmQgQw" })
  @Matches(/^[A-Za-z0-9_-]{1,64}$/)
  sig!: string;
}

export class SampleSpeakerView {
  @ApiProperty({ format: "uuid", description: "Mã người nói trong sổ", example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ description: "Mã spk_NNN", example: "spk_007" })
  code!: string;

  @ApiPropertyOptional({ nullable: true, description: "Tên thật; null khi giọng đã xoá", example: "Nguyễn Văn An" })
  name!: string | null;
}

export class SamplePhraseView {
  @ApiProperty({ format: "uuid", description: "Mã câu", example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ description: "Chữ người nói được nhắc đọc", example: "bật đèn phòng khách" })
  text!: string;

  @ApiProperty({ enum: PhraseKind, enumName: "PhraseKind", description: "Loại câu", example: "COMMAND" })
  kind!: PhraseKind;
}

export class SampleView {
  @ApiProperty({ format: "uuid", description: "Mã mẫu", example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ enum: SampleSource, enumName: "SampleSource", description: "Nguồn của mẫu", example: "BROWSER" })
  source!: SampleSource;

  @ApiPropertyOptional({ format: "uuid", nullable: true, description: "Phiên thu chứa mẫu", example: ID_EXAMPLE })
  sessionId!: string | null;

  @ApiProperty({ type: SampleSpeakerView, description: "Người nói" })
  speaker!: SampleSpeakerView;

  @ApiPropertyOptional({ type: SamplePhraseView, nullable: true, description: "Câu được nhắc đọc" })
  phrase!: SamplePhraseView | null;

  @ApiPropertyOptional({ enum: SampleStyle, enumName: "SampleStyle", nullable: true, description: "Kiểu đọc", example: "LOUD" })
  style!: SampleStyle | null;

  @ApiProperty({ description: "Lần thu thứ mấy của câu và kiểu ấy trong phiên, từ 1", example: 1 })
  take!: number;

  @ApiProperty({ description: "Độ dài, mili giây", example: 1820 })
  durationMs!: number;

  @ApiProperty({ enum: SampleStatus, enumName: "SampleStatus", description: "Trạng thái: PENDING chờ kiểm, REVIEW chờ người duyệt", example: "ACCEPTED" })
  status!: SampleStatus;

  @ApiPropertyOptional({ nullable: true, description: "Lý do bị bỏ: NOTHING_HEARD, WRONG_WORDS hay PERSON", example: null })
  reason!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Chữ máy nghe đã chuẩn hoá như câu mẫu", example: "bật đèn phòng khách" })
  heard!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "CER giữa chữ máy nghe và câu mẫu, 0 là khớp hẳn", example: 0.05 })
  cer!: number | null;

  @ApiPropertyOptional({ type: TranscriptView, nullable: true, description: "Chữ có mốc giây: của câu mẫu khi mẫu được nhận, không thì của máy nghe" })
  transcript!: TranscriptView | null;

  @ApiProperty({ description: "Đường ký có hạn tới tệp WAV của mẫu, tính từ gốc của api như ảnh của Nhật ký", example: "/samples/9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a/audio?exp=1796360400&sig=Qm9h" })
  audioLink!: string;

  @ApiPropertyOptional({ nullable: true, description: "Tên người đã duyệt tay", example: null })
  reviewedBy!: string | null;

  @ApiProperty({ format: "date-time", description: "Lúc thu, giờ UTC", example: "2026-12-05T02:15:00.000Z" })
  createdAt!: string;
}

export class SamplePageView {
  @ApiProperty({ type: [SampleView], description: "Các mẫu của trang, mới trước" })
  rows!: SampleView[];

  @ApiProperty({ description: "Số mẫu khớp bộ lọc", example: 120 })
  total!: number;
}

export class SampleCountsView {
  @ApiProperty({ description: "Mọi mẫu khớp các bộ lọc khác", example: 120 })
  all!: number;

  @ApiProperty({ description: "Chờ kiểm", example: 1 })
  PENDING!: number;

  @ApiProperty({ description: "Được nhận", example: 90 })
  ACCEPTED!: number;

  @ApiProperty({ description: "Bị bỏ", example: 20 })
  REJECTED!: number;

  @ApiProperty({ description: "Chờ người duyệt", example: 9 })
  REVIEW!: number;

  @ApiProperty({ description: "Ngưỡng CER đang dùng: tới đây thì nhận", example: 0.2 })
  acceptCer!: number;

  @ApiProperty({ description: "Ngưỡng CER đang dùng: từ đây thì bỏ", example: 0.5 })
  rejectCer!: number;
}

export class ReviewedSamplesView {
  @ApiProperty({ description: "Số mẫu đã đổi trạng thái", example: 3 })
  changed!: number;
}
