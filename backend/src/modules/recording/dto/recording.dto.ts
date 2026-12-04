import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { BoardTakeState, RecordingSource, SampleStyle } from "@prisma/client";
import { Transform, Type } from "class-transformer";
import { ArrayMaxSize, ArrayUnique, IsArray, IsBoolean, IsEnum, IsInt, IsOptional, IsUUID, Matches, Max, Min } from "class-validator";

import { OffsetPageDto } from "../../../common/dto/pagination.dto.js";
import { DEVICE_ID } from "../../devices/dto/device.dto.js";
import { SamplePhraseView, SampleSpeakerView, SampleView } from "../../samples/dto/sample.dto.js";

// The most phrases one session asks for, so a phone shows its list whole.
export const SESSION_PHRASES_MAX = 50;
const TAKES_MAX = 10;
const ID_EXAMPLE = "3e2d1c0b-9a8f-4e7d-8c6b-5a4f3e2d1c0b";

const asFlag = ({ value }: { value: unknown }) => (value === "true" ? true : value === "false" ? false : value);

export class OpenSessionDto {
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

  @ApiPropertyOptional({ description: "Board thu mẫu bằng micro của nó; trống là micro của trình duyệt", example: "sr-30eda01e4630" })
  @IsOptional()
  @Matches(DEVICE_ID)
  deviceId?: string;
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

/** What a missed take is called: ASKED past its seconds and SAMPLE_BOARD_SLACK_SECONDS, worked out when read. */
export const TAKE_MISSED = "MISSED";
export type TakeShown = BoardTakeState | typeof TAKE_MISSED;

export class BoardTakeView {
  @ApiProperty({ format: "uuid", description: "Mã lần thu, cũng là sampleId của RECORD_SAMPLE", example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ format: "uuid", description: "Câu của ô", example: ID_EXAMPLE })
  phraseId!: string;

  @ApiProperty({ enum: SampleStyle, enumName: "SampleStyle", description: "Kiểu đọc của ô", example: "NORMAL" })
  style!: SampleStyle;

  @ApiProperty({ description: "Lần thu của ô, từ 1", example: 1 })
  take!: number;

  @ApiProperty({ description: "Board thu lâu nhất bao nhiêu giây; nó dừng sớm khi người đọc dứt câu", example: 10 })
  seconds!: number;

  @ApiProperty({
    enum: [...Object.values(BoardTakeState), TAKE_MISSED],
    description: "ASKED: board đang thu hay đang gửi; RECORDED: mẫu đã tới; FAILED: board báo lỗi; MISSED: quá hạn mà chưa có mẫu",
    example: "ASKED",
  })
  state!: TakeShown;

  @ApiPropertyOptional({ nullable: true, description: "Mã lỗi board báo, hay lý do mẫu tới muộn không được giữ", example: "VISION_BUSY" })
  reason!: string | null;

  @ApiPropertyOptional({ format: "uuid", nullable: true, description: "Mẫu lần thu này ra", example: null })
  sampleId!: string | null;

  @ApiProperty({ format: "date-time", description: "Lúc bấm Thu, giờ UTC", example: "2026-12-05T02:15:00.000Z" })
  askedAt!: string;

  @ApiProperty({ format: "date-time", description: "Quá lúc này mà chưa có mẫu thì lần thu là lỡ", example: "2026-12-05T02:15:40.000Z" })
  expiresAt!: string;
}

export class SessionDeviceView {
  @ApiProperty({ description: "Mã board", example: "sr-30eda01e4630" })
  deviceId!: string;

  @ApiPropertyOptional({ nullable: true, description: "Tên đặt cho board", example: "Board kho" })
  name!: string | null;

  @ApiProperty({ description: "Board có đang nối không", example: true })
  online!: boolean;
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

  @ApiPropertyOptional({ type: SessionDeviceView, nullable: true, description: "Board thu của phiên; null với micro của trình duyệt" })
  device!: SessionDeviceView | null;

  @ApiPropertyOptional({ type: BoardTakeView, nullable: true, description: "Lần bấm Thu mới nhất của phiên thu qua board; null khi chưa có" })
  boardTake!: BoardTakeView | null;
}

export class SessionPageView {
  @ApiProperty({ type: [SessionRowView], description: "Các phiên của trang, mới mở trước" })
  rows!: SessionRowView[];

  @ApiProperty({ description: "Số phiên khớp bộ lọc", example: 8 })
  total!: number;
}
