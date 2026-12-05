import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { RecordingSource, SampleStyle } from "@prisma/client";
import { Transform, Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsEnum, IsIn, IsInt, IsOptional, IsUUID, Matches, Max, Min } from "class-validator";

import { OffsetPageDto } from "../../../common/dto/pagination.dto.js";
import { BATCH_MAX, DEVICE_ID } from "../../devices/dto/device.dto.js";
import { SamplePhraseView, SampleSpeakerView, SampleView } from "../../samples/dto/sample.dto.js";

// The most phrases one session asks for, so a phone shows its list whole.
export const SESSION_PHRASES_MAX = 50;
const TAKES_MAX = 10;
const STYLES_MAX = Object.keys(SampleStyle).length;
const ID_EXAMPLE = "3e2d1c0b-9a8f-4e7d-8c6b-5a4f3e2d1c0b";
const STYLES_DOC =
  "Kiểu đọc theo thứ tự thu, mỗi kiểu một vòng qua mọi câu: NORMAL, LOUD, SOFT, LOW_PITCH (trầm), HIGH_PITCH (bổng) cách board " +
  "khoảng 1 m, FAR khoảng 2 m, NEAR một gang tay; bỏ trống là SAMPLE_STYLES của api";

/** The reading styles and takes a session asks of each phrase, each defaulting to the api's SAMPLE_STYLES and SAMPLE_TAKES. */
class SessionStylesDto {
  @ApiPropertyOptional({ enum: SampleStyle, enumName: "SampleStyle", isArray: true, description: STYLES_DOC, example: ["NORMAL", "FAR"] })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(STYLES_MAX)
  @ArrayUnique()
  @IsEnum(SampleStyle, { each: true })
  styles?: SampleStyle[];

  @ApiPropertyOptional({ minimum: 1, maximum: TAKES_MAX, description: "Số lần mỗi câu mỗi kiểu; bỏ trống là SAMPLE_TAKES của api", example: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(TAKES_MAX)
  takes?: number;
}

const asFlag = ({ value }: { value: unknown }) => (value === "true" ? true : value === "false" ? false : value);

export class OpenSessionDto extends SessionStylesDto {
  @ApiProperty({ format: "uuid", description: "Người nói có phiếu còn hiệu lực", example: ID_EXAMPLE })
  @IsUUID()
  speakerId!: string;

  @ApiPropertyOptional({
    type: [String],
    description: `Các câu theo thứ tự nhắc, tối đa ${SESSION_PHRASES_MAX}; trống là mọi câu còn dùng, câu đánh thức trước`,
    example: [ID_EXAMPLE],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(SESSION_PHRASES_MAX)
  @ArrayUnique()
  @IsUUID("all", { each: true })
  phraseIds?: string[];

}

export class ListSessionsDto extends OffsetPageDto {
  @ApiPropertyOptional({ format: "uuid", description: "Chỉ phiên của người nói này", example: ID_EXAMPLE })
  @IsOptional()
  @IsUUID()
  speakerId?: string;

  @ApiPropertyOptional({ description: "true: chỉ phiên còn mở; false: chỉ phiên đã đóng", example: true })
  @IsOptional()
  @Transform(asFlag)
  @IsBoolean()
  open?: boolean;

  @ApiPropertyOptional({ description: "Chỉ phiên thu trên board này (KẾ HOẠCH §10.7)", example: "sr-30eda01e4630" })
  @IsOptional()
  @Matches(DEVICE_ID)
  deviceId?: string;

  @ApiPropertyOptional({ enum: RecordingSource, enumName: "RecordingSource", description: "Chỉ phiên của nguồn này", example: "BOARD" })
  @IsOptional()
  @IsEnum(RecordingSource)
  source?: RecordingSource;
}

export class UploadSampleDto {
  @ApiProperty({ format: "uuid", description: "Câu vừa đọc, một câu của phiên", example: ID_EXAMPLE })
  @IsUUID()
  phraseId!: string;

  @ApiProperty({ enum: SampleStyle, enumName: "SampleStyle", description: "Kiểu đọc vừa được nhắc, một kiểu của phiên", example: "LOUD" })
  @IsEnum(SampleStyle)
  style!: SampleStyle;

  @ApiProperty({ minimum: 1, maximum: TAKES_MAX, description: "Lần thu thứ mấy của câu và kiểu ấy, từ 1", example: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(TAKES_MAX)
  take!: number;
}

export class SessionSlotView {
  @ApiProperty({ format: "uuid", description: "Câu của ô", example: ID_EXAMPLE })
  phraseId!: string;

  @ApiProperty({ enum: SampleStyle, enumName: "SampleStyle", description: "Kiểu đọc của ô", example: "NORMAL" })
  style!: SampleStyle;

  @ApiProperty({ description: "Lần thu của ô, từ 1", example: 1 })
  take!: number;

  @ApiPropertyOptional({ type: SampleView, nullable: true, description: "Mẫu mới nhất của ô; null khi chưa thu" })
  sample!: SampleView | null;
}

export class SessionDeviceView {
  @ApiProperty({ description: "Mã board", example: "sr-30eda01e4630" })
  deviceId!: string;

  @ApiPropertyOptional({ nullable: true, description: "Tên đặt cho board", example: "Board kho" })
  name!: string | null;

  @ApiProperty({ description: "Board có đang nối không", example: true })
  online!: boolean;
}

export class SessionRowView {
  @ApiProperty({ format: "uuid", description: "Mã phiên", example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ type: SampleSpeakerView, description: "Người nói của phiên" })
  speaker!: SampleSpeakerView;

  @ApiProperty({ enum: RecordingSource, enumName: "RecordingSource", description: "Micro của trình duyệt hay của board", example: "BROWSER" })
  source!: RecordingSource;

  @ApiProperty({ description: "Số ô đã có mẫu được nhận hay chờ duyệt", example: 7 })
  done!: number;

  @ApiProperty({ description: "Số ô của phiên: câu nhân kiểu đọc nhân số lần", example: 20 })
  total!: number;

  @ApiProperty({ format: "date-time", description: "Lúc mở, giờ UTC", example: "2026-12-05T02:15:00.000Z" })
  openedAt!: string;

  @ApiPropertyOptional({ format: "date-time", nullable: true, description: "Lúc đóng, giờ UTC; null khi còn mở", example: null })
  closedAt!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Tên người mở phiên", example: "Kỹ sư Một" })
  openedBy!: string | null;

  @ApiPropertyOptional({ type: SessionDeviceView, nullable: true, description: "Board của phiên thu trên board; null với micro của trình duyệt" })
  device!: SessionDeviceView | null;
}

export class SessionView extends SessionRowView {
  @ApiProperty({ type: [SamplePhraseView], description: "Các câu theo thứ tự nhắc" })
  phrases!: SamplePhraseView[];

  @ApiProperty({ enum: SampleStyle, enumName: "SampleStyle", isArray: true, description: "Các kiểu đọc theo thứ tự nhắc", example: ["NORMAL", "LOUD"] })
  styles!: SampleStyle[];

  @ApiProperty({ description: "Số lần thu mỗi câu mỗi kiểu", example: 1 })
  takes!: number;

  @ApiProperty({ description: "Một mẫu dài nhất bao nhiêu giây, như SAMPLE_MAX_SECONDS; trang thu tự dừng ở đó", example: 10 })
  maxSeconds!: number;

  @ApiProperty({ type: [SessionSlotView], description: "Mọi ô theo thứ tự nhắc: câu, rồi kiểu, rồi lần" })
  slots!: SessionSlotView[];
}

export class SessionPageView {
  @ApiProperty({ type: [SessionRowView], description: "Các phiên của trang, mới mở trước" })
  rows!: SessionRowView[];

  @ApiProperty({ description: "Số phiên khớp bộ lọc", example: 8 })
  total!: number;
}

// Which phrases the work takes: every active one, or those of one kind.
export const ASSIGN_PHRASES = ["ALL", "WAKE", "COMMAND"] as const;
export type AssignPhrases = (typeof ASSIGN_PHRASES)[number];

export class AssignDto extends SessionStylesDto {
  @ApiProperty({ type: [String], description: `Người nói được giao, 1 tới ${BATCH_MAX}; trống chỉ khi dryRun, để xem câu sẽ thu`, example: [ID_EXAMPLE] })
  @IsArray()
  @ArrayMaxSize(BATCH_MAX)
  @ArrayUnique()
  @IsUUID("all", { each: true })
  speakerIds!: string[];

  @ApiProperty({ description: "Board có camera nơi họ đứng thu, trên trang của chính board", example: "sr-30eda01e4630" })
  @Matches(DEVICE_ID)
  deviceId!: string;

  @ApiPropertyOptional({ enum: ASSIGN_PHRASES, description: "Câu của việc thu: mọi câu còn dùng, chỉ câu đánh thức, hay chỉ câu lệnh", example: "ALL" })
  @IsOptional()
  @IsIn(ASSIGN_PHRASES)
  phrases?: AssignPhrases;

  @ApiPropertyOptional({ description: "true: chỉ xem trước ai lên board, ai bị bỏ, không giao gì", example: true })
  @IsOptional()
  @Transform(asFlag)
  @IsBoolean()
  dryRun?: boolean;
}

export class AssignedPersonView {
  @ApiProperty({ format: "uuid", description: "Người nói", example: ID_EXAMPLE })
  speakerId!: string;

  @ApiProperty({ description: "Mã spk_NNN", example: "spk_007" })
  code!: string;

  @ApiPropertyOptional({ nullable: true, description: "Tên thật; null khi giọng đã xoá", example: "Nguyễn Thị Cúc" })
  name!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Vì sao người ấy không lên board: CONSENT_MISSING, ALREADY_ON_BOARD, SPEAKER_NOT_FOUND; null khi lên", example: null })
  reason!: string | null;

  @ApiPropertyOptional({ format: "uuid", nullable: true, description: "Phiên thu trên board của người ấy; null khi xem trước hay bị bỏ", example: null })
  sessionId!: string | null;
}

export class AssignExamplesView {
  @ApiProperty({ type: [String], description: "Vài câu đánh thức sẽ thu", example: ["vừng ơi", "trợ lý"] })
  wake!: string[];

  @ApiProperty({ type: [String], description: "Vài câu lệnh sẽ thu", example: ["bật đèn", "tắt quạt"] })
  commands!: string[];
}

export class AssignView {
  @ApiProperty({ description: "Board của việc thu", example: "sr-30eda01e4630" })
  deviceId!: string;

  @ApiProperty({ description: "Số câu mỗi người đọc", example: 26 })
  phrases!: number;

  @ApiProperty({ description: "Trong đó số câu đánh thức", example: 2 })
  wake!: number;

  @ApiProperty({ description: "Trong đó số câu lệnh", example: 24 })
  commands!: number;

  @ApiProperty({ type: [String], description: "Kiểu đọc mỗi câu theo thứ tự thu: các kiểu đã chọn, hay SAMPLE_STYLES", example: ["NORMAL", "LOUD", "FAR"] })
  styles!: string[];

  @ApiProperty({ description: "Số lần mỗi câu mỗi kiểu: số đã chọn, hay SAMPLE_TAKES", example: 2 })
  takes!: number;

  @ApiProperty({ description: "Số lần thu mỗi người: câu × kiểu × lần", example: 260 })
  perPerson!: number;

  @ApiProperty({ description: "Số giây chừng chừng mỗi người bỏ ra, 10 giây một lần thu", example: 2600 })
  perPersonSeconds!: number;

  @ApiProperty({ type: AssignExamplesView, description: "Vài câu ví dụ mỗi loại" })
  examples!: AssignExamplesView;

  @ApiProperty({ type: [AssignedPersonView], description: "Người lên board, theo thứ tự đã chọn" })
  assigned!: AssignedPersonView[];

  @ApiProperty({ type: [AssignedPersonView], description: "Người bị bỏ, kèm lý do" })
  skipped!: AssignedPersonView[];
}

export class RecorderSpeakerView {
  @ApiProperty({ format: "uuid", description: "Người đọc mẫu", example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ description: "Mã người đọc mẫu", example: "spk_007" })
  code!: string;

  @ApiPropertyOptional({ nullable: true, description: "Tên; trống khi giọng đã bị xoá theo yêu cầu", example: "Nguyễn Thị Cúc" })
  name!: string | null;
}

export class RecorderView {
  @ApiProperty({ type: RecorderSpeakerView, description: "Người thu" })
  speaker!: RecorderSpeakerView;

  @ApiProperty({ enum: ["VALID", "MISSING"], description: "Phiếu TRAINING hay EVALUATION còn hiệu lực không" })
  consent!: "VALID" | "MISSING";

  @ApiPropertyOptional({ nullable: true, description: "Việc thu đang mở của người này trên board, nếu có" })
  sessionId!: string | null;

  @ApiProperty({ description: "Số ô đã có mẫu giữ trong việc đang mở", example: 12 })
  done!: number;

  @ApiProperty({ description: "Số ô của việc đang mở, 0 khi không có", example: 260 })
  total!: number;

  @ApiPropertyOptional({ enum: SampleStyle, enumName: "SampleStyle", nullable: true, description: "Kiểu đọc người ấy đang tới trong việc đang mở; null khi không có việc", example: "FAR" })
  nextStyle!: SampleStyle | null;

  @ApiProperty({ description: "Lúc vào danh sách của board, ISO 8601" })
  addedAt!: string;
}

export class SessionDefaultsView {
  @ApiProperty({ enum: SampleStyle, enumName: "SampleStyle", isArray: true, description: "Kiểu đọc mặc định theo thứ tự thu, SAMPLE_STYLES", example: ["NORMAL", "LOUD", "SOFT", "FAR", "NEAR"] })
  styles!: SampleStyle[];

  @ApiProperty({ description: "Số lần mặc định mỗi câu mỗi kiểu, SAMPLE_TAKES", example: 1 })
  takes!: number;
}
