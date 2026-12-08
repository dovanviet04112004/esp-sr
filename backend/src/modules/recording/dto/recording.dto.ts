import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { RecordingSource, SampleStyle, SpeakerGender, SpeakerRegion } from "@prisma/client";
import { Transform, Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsEnum, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from "class-validator";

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
  @ApiProperty({ type: [SamplePhraseView], description: "Các câu theo thứ tự nhắc, rồi các câu gần giống câu đánh thức" })
  phrases!: SamplePhraseView[];

  @ApiProperty({ enum: SampleStyle, enumName: "SampleStyle", isArray: true, description: "Các kiểu đọc theo thứ tự nhắc", example: ["NORMAL", "LOUD"] })
  styles!: SampleStyle[];

  @ApiProperty({ description: "Số lần thu mỗi câu mỗi kiểu", example: 1 })
  takes!: number;

  @ApiProperty({ description: "Một mẫu dài nhất bao nhiêu giây, như SAMPLE_MAX_SECONDS; trang thu tự dừng ở đó", example: 10 })
  maxSeconds!: number;

  @ApiProperty({ type: [SessionSlotView], description: "Mọi ô theo thứ tự nhắc: từng kiểu, trong kiểu là câu rồi lần, rồi câu gần giống của kiểu ấy" })
  slots!: SessionSlotView[];
}

export class SessionPageView {
  @ApiProperty({ type: [SessionRowView], description: "Các phiên của trang, mới mở trước" })
  rows!: SessionRowView[];

  @ApiProperty({ description: "Số phiên khớp bộ lọc", example: 8 })
  total!: number;
}

// Which phrases the work takes: every active one, or those of one kind.
export const WORK_PHRASES = ["ALL", "WAKE", "COMMAND"] as const;
export type WorkPhrases = (typeof WORK_PHRASES)[number];

export class GiveWorkDto extends SessionStylesDto {
  @ApiProperty({
    type: [String],
    description: `Các board nhận việc, tới ${BATCH_MAX}; trống chỉ khi dryRun, để xem mỗi người đọc bao nhiêu trước khi chọn board`,
    example: ["sr-30eda01e4630"],
  })
  @IsArray()
  @ArrayMaxSize(BATCH_MAX)
  @ArrayUnique()
  @Matches(DEVICE_ID, { each: true })
  deviceIds!: string[];

  @ApiPropertyOptional({ enum: WORK_PHRASES, description: "Câu của việc thu: mọi câu còn dùng, chỉ câu đánh thức, hay chỉ câu lệnh", example: "ALL" })
  @IsOptional()
  @IsIn(WORK_PHRASES)
  phrases?: WorkPhrases;

  @ApiPropertyOptional({
    type: [String],
    description: "Chỉ những câu đánh thức đang dùng này, mỗi câu kèm các câu gần giống của nó; trống: mọi câu đánh thức đang dùng. Câu không phải câu WAKE đang dùng thì PHRASES_NONE khi không còn câu nào",
    example: ["4b1c2d3e-5f60-4718-9a2b-3c4d5e6f7a8b"],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(BATCH_MAX)
  @ArrayUnique()
  @IsUUID("all", { each: true })
  wakeIds?: string[];

  @ApiPropertyOptional({ description: "true: chỉ xem trước board nào nhận, board nào bị thay việc, board nào bị bỏ; không giao gì", example: true })
  @IsOptional()
  @Transform(asFlag)
  @IsBoolean()
  dryRun?: boolean;
}

export class GivenBoardView {
  @ApiProperty({ description: "Mã board", example: "sr-30eda01e4630" })
  deviceId!: string;

  @ApiPropertyOptional({ nullable: true, description: "Tên đặt cho board", example: "Board C phòng khách" })
  name!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Vì sao board không nhận việc: DEVICE_NOT_FOUND, BOARD_NO_PAGE; null khi nhận", example: null })
  reason!: string | null;

  @ApiProperty({ description: "Board đang có việc thu chưa xong, việc mới sẽ thay nó", example: false })
  replaces!: boolean;

  @ApiProperty({ description: "Số người đã ghi tên trên board, còn phiếu, được mở phần việc ngay", example: 2 })
  people!: number;
}

export class WorkExamplesView {
  @ApiProperty({ type: [String], description: "Vài câu đánh thức sẽ thu", example: ["vừng ơi", "trợ lý"] })
  wake!: string[];

  @ApiProperty({ type: [String], description: "Vài câu lệnh sẽ thu", example: ["bật đèn", "tắt quạt"] })
  commands!: string[];

  @ApiProperty({ type: [String], description: "Vài câu gần giống câu đánh thức sẽ thu, mỗi câu một lần", example: ["mừng ơi", "vừng"] })
  near!: string[];

  @ApiProperty({ type: [String], description: "Các câu đánh thức của việc chưa có câu gần giống nào: wake của từ ấy học thiếu mẫu âm khó", example: ["trợ lý"] })
  wakeWithoutNear!: string[];
}

export class GiveWorkView {
  @ApiProperty({ description: "Số câu mỗi người đọc", example: 26 })
  phrases!: number;

  @ApiProperty({ description: "Trong đó số câu đánh thức", example: 2 })
  wake!: number;

  @ApiProperty({ description: "Trong đó số câu lệnh", example: 24 })
  commands!: number;

  @ApiProperty({
    description: "Số câu gần giống câu đánh thức đi kèm khi việc có câu đánh thức; mỗi câu đọc một lần, kiểu xoay vòng (KẾ HOẠCH §10.7)",
    example: 18,
  })
  near!: number;

  @ApiProperty({ enum: SampleStyle, enumName: "SampleStyle", isArray: true, description: "Kiểu đọc theo thứ tự thu: các kiểu đã chọn, hay SAMPLE_STYLES", example: ["NORMAL", "LOUD", "FAR"] })
  styles!: SampleStyle[];

  @ApiProperty({ description: "Số lần mỗi câu mỗi kiểu: số đã chọn, hay SAMPLE_TAKES", example: 2 })
  takes!: number;

  @ApiProperty({ description: "Số lần thu mỗi người: câu × kiểu × lần, cộng số câu gần giống", example: 278 })
  perPerson!: number;

  @ApiProperty({ description: "Số giây chừng chừng mỗi người bỏ ra, 10 giây một lần thu", example: 2600 })
  perPersonSeconds!: number;

  @ApiProperty({ type: WorkExamplesView, description: "Vài câu ví dụ mỗi loại" })
  examples!: WorkExamplesView;

  @ApiProperty({ type: [GivenBoardView], description: "Từng board đã chọn, theo thứ tự đã chọn" })
  boards!: GivenBoardView[];

  @ApiProperty({ description: "Số board nhận việc", example: 12 })
  given!: number;

  @ApiProperty({ description: "Trong đó số board đang có việc chưa xong, bị thay", example: 2 })
  replaced!: number;

  @ApiProperty({ description: "Số board bị bỏ", example: 1 })
  skipped!: number;
}

const WORK_SEARCH_MAX = 64;

export class ListWorkDto extends OffsetPageDto {
  @ApiPropertyOptional({ maxLength: WORK_SEARCH_MAX, description: "Tìm theo tên hay mã board và tên hay mã người đã ghi tên, không phân biệt dấu", example: "bep" })
  @IsOptional()
  @IsString()
  @MaxLength(WORK_SEARCH_MAX)
  search?: string;

  @ApiPropertyOptional({ description: "true: chỉ việc còn mở; false: chỉ việc đã đóng", example: true })
  @IsOptional()
  @Transform(asFlag)
  @IsBoolean()
  open?: boolean;

  @ApiPropertyOptional({ description: "Chỉ việc của board này", example: "sr-30eda01e4630" })
  @IsOptional()
  @Matches(DEVICE_ID)
  deviceId?: string;

  @ApiPropertyOptional({
    type: String,
    description: `Chỉ việc của các board này, mã cách nhau bằng dấu phẩy, tới ${BATCH_MAX} board`,
    example: "sr-30eda01e4630,sr-30eda01e4631",
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (typeof value === "string" ? value.split(",").filter(Boolean) : value))
  @IsArray()
  @ArrayMaxSize(BATCH_MAX)
  @Matches(DEVICE_ID, { each: true })
  deviceIds?: string[];
}

export class VerdictCountsView {
  @ApiProperty({ description: "Số mẫu máy hay người đã nhận", example: 120 })
  accepted!: number;

  @ApiProperty({ description: "Số mẫu bị bỏ, phải thu lại", example: 8 })
  rejected!: number;

  @ApiProperty({ description: "Số mẫu máy chưa chắc, chờ người nghe", example: 5 })
  review!: number;

  @ApiProperty({ description: "Số mẫu máy đang kiểm", example: 1 })
  checking!: number;
}

export class WorkView {
  @ApiProperty({ format: "uuid", description: "Mã việc thu", example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ type: SessionDeviceView, description: "Board của việc" })
  device!: SessionDeviceView;

  @ApiProperty({ description: "Số câu mỗi người đọc", example: 26 })
  phrases!: number;

  @ApiProperty({ description: "Số câu gần giống câu đánh thức, mỗi câu đọc một lần", example: 18 })
  near!: number;

  @ApiProperty({ enum: SampleStyle, enumName: "SampleStyle", isArray: true, description: "Kiểu đọc theo thứ tự thu", example: ["NORMAL", "LOUD", "FAR"] })
  styles!: SampleStyle[];

  @ApiProperty({ description: "Số lần mỗi câu mỗi kiểu", example: 2 })
  takes!: number;

  @ApiProperty({ description: "Số người đã ghi tên và có phần trong việc này", example: 3 })
  people!: number;

  @ApiProperty({ description: "Số ô đã có mẫu được nhận hay chờ duyệt, cộng mọi người", example: 140 })
  done!: number;

  @ApiProperty({ description: "Số ô của mọi người: người × câu × kiểu × lần", example: 780 })
  total!: number;

  @ApiProperty({ type: VerdictCountsView, description: "Mẫu của việc theo kết quả kiểm, cộng mọi người, kể cả mẫu đã bị bỏ rồi thu lại" })
  verdicts!: VerdictCountsView;

  @ApiProperty({ format: "date-time", description: "Lúc giao, giờ UTC", example: "2026-12-05T02:15:00.000Z" })
  openedAt!: string;

  @ApiPropertyOptional({ nullable: true, description: "Tên người giao", example: "Kỹ sư Một" })
  openedBy!: string | null;

  @ApiPropertyOptional({ format: "date-time", nullable: true, description: "Lúc đóng, giờ UTC; null khi còn mở", example: null })
  closedAt!: string | null;
}

export class WorkPageView {
  @ApiProperty({ type: [WorkView], description: "Các việc của trang, mới giao trước" })
  rows!: WorkView[];

  @ApiProperty({ description: "Số việc khớp bộ lọc", example: 4 })
  total!: number;
}

export class RecorderSpeakerView {
  @ApiProperty({ format: "uuid", description: "Người đọc mẫu", example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ description: "Mã người đọc mẫu", example: "spk_007" })
  code!: string;

  @ApiPropertyOptional({ nullable: true, description: "Tên; trống khi giọng đã bị xoá theo yêu cầu", example: "Nguyễn Thị Cúc" })
  name!: string | null;

  @ApiPropertyOptional({ enum: SpeakerGender, enumName: "SpeakerGender", nullable: true, description: "Giọng nam hay nữ", example: "FEMALE" })
  gender!: SpeakerGender | null;

  @ApiPropertyOptional({ enum: SpeakerRegion, enumName: "SpeakerRegion", nullable: true, description: "Vùng giọng", example: "NAM" })
  region!: SpeakerRegion | null;
}

export class RecorderView {
  @ApiProperty({ type: RecorderSpeakerView, description: "Người thu" })
  speaker!: RecorderSpeakerView;

  @ApiProperty({ enum: ["VALID", "MISSING"], description: "Phiếu TRAINING hay EVALUATION còn hiệu lực không" })
  consent!: "VALID" | "MISSING";

  @ApiPropertyOptional({ nullable: true, description: "Phần việc đang mở của người này trên board, nếu có" })
  sessionId!: string | null;

  @ApiProperty({ description: "Số ô đã có mẫu giữ trong phần việc ấy", example: 12 })
  done!: number;

  @ApiProperty({ description: "Số ô của phần việc ấy, 0 khi không có", example: 260 })
  total!: number;

  @ApiPropertyOptional({ enum: SampleStyle, enumName: "SampleStyle", nullable: true, description: "Kiểu đọc người ấy đang tới; null khi không có việc", example: "FAR" })
  nextStyle!: SampleStyle | null;

  @ApiProperty({ description: "Lúc vào danh sách của board, ISO 8601" })
  addedAt!: string;
}

export class WorkPersonView {
  @ApiProperty({ type: RecorderSpeakerView, description: "Người thu" })
  speaker!: RecorderSpeakerView;

  @ApiProperty({ enum: ["VALID", "MISSING"], description: "Phiếu TRAINING hay EVALUATION còn hiệu lực không" })
  consent!: "VALID" | "MISSING";

  @ApiProperty({ format: "uuid", description: "Phần việc của người ấy, một phiên thu", example: ID_EXAMPLE })
  sessionId!: string;

  @ApiProperty({ description: "Số ô đã có mẫu giữ", example: 12 })
  done!: number;

  @ApiProperty({ description: "Số ô của phần việc", example: 260 })
  total!: number;

  @ApiPropertyOptional({ enum: SampleStyle, enumName: "SampleStyle", nullable: true, description: "Kiểu đọc người ấy đang tới; null khi xong", example: "FAR" })
  nextStyle!: SampleStyle | null;

  @ApiProperty({ type: VerdictCountsView, description: "Mẫu của người ấy theo kết quả kiểm" })
  verdicts!: VerdictCountsView;

  @ApiProperty({ description: "Phần việc còn mở không", example: true })
  open!: boolean;
}

export class WorkDetailView extends WorkView {
  @ApiProperty({ type: [WorkPersonView], description: "Người đã ghi tên, ai vào trước đứng trước" })
  recorders!: WorkPersonView[];
}

export class BoardRecordersView {
  @ApiPropertyOptional({ type: WorkView, nullable: true, description: "Việc thu đang mở của board; null khi không có" })
  work!: WorkView | null;

  @ApiProperty({ type: [RecorderView], description: "Người thu của board, ai vào trước đứng trước" })
  people!: RecorderView[];
}

export class SessionDefaultsView {
  @ApiProperty({ enum: SampleStyle, enumName: "SampleStyle", isArray: true, description: "Kiểu đọc mặc định theo thứ tự thu, SAMPLE_STYLES", example: ["NORMAL", "LOUD", "SOFT", "FAR", "NEAR"] })
  styles!: SampleStyle[];

  @ApiProperty({ description: "Số lần mặc định mỗi câu mỗi kiểu, SAMPLE_TAKES", example: 1 })
  takes!: number;
}
