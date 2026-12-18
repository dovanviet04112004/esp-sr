import { ApiProperty, ApiPropertyOptional, IntersectionType } from "@nestjs/swagger";
import { ActionKind, CaptureClock, CaptureMode, EntryState } from "@prisma/client";
import { Transform } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsEnum, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength } from "class-validator";

import { CursorPageDto } from "../../../common/dto/pagination.dto.js";
import { BATCH_MAX, DEVICE_ID } from "../../devices/dto/device.dto.js";

const SEARCH_MAX = 64;
// The bounds of contracts/schema/transcript.schema.json.
const TRANSCRIPT_SEGMENTS_MAX = 256;
const TRANSCRIPT_SEGMENT_TEXT_MAX = 1024;
// A cue holds a word, and no control character but white space.
const CUE_TEXT = /^(?=[^]*\S)[^\u0000-\u0008\u000b\u000c\u000e-\u001f]*$/;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
// A class name as detections.schema.json allows one, less the comma a list of them is sent with.
export const LABEL = /^[^\u0000-\u001f,]{1,31}$/;
// The web sends the names whose Vietnamese label holds the typed text; a model with more classes is cut here.
const LABELS_MAX = 100;
// A vision version as heartbeat.schema.json allows one.
const VISION_VERSION = /^[0-9A-Za-z._+-]{1,32}$/;

function listOf({ value }: { value: unknown }): unknown {
  return typeof value === "string" ? value.split(",").filter((one) => one !== "") : value;
}

// The reasons of quality.schema.json, in the rules' order (KEHOACH 3.19).
export const QUALITY_REASONS = ["DARK", "BRIGHT", "BLURRY", "NOTHING", "SMALL", "CUT"] as const;
export type QualityReason = (typeof QUALITY_REASONS)[number];
export const CAPTURE_QUALITIES = ["SHORT", "OK"] as const;
export type CaptureQuality = (typeof CAPTURE_QUALITIES)[number];
/** The filter's word for captures under no kind of work; a key is lower case, so none is ever this. */
export const NO_ACTIVITY = "NONE";
const ACTIVITY = /^(NONE|[a-z0-9_]{1,32})$/;

export class CaptureFilterDto {
  @ApiPropertyOptional({
    maxLength: SEARCH_MAX,
    description:
      "Tìm trong mã và tên board, tên việc, tên lớp nhận diện (tiếng Anh, như person), chữ của ghi chú, và ngày gõ như 4/12, " +
      "4/12/2026 hay 2026-12-04; không phân biệt dấu và hoa thường",
    example: "phong khach",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SEARCH_MAX)
  search?: string;

  @ApiPropertyOptional({
    type: String,
    description:
      "Tên lớp, cách nhau bằng dấu phẩy, mà web thấy nhãn tiếng Việt của chúng (GET /detect-labels) khớp chữ tìm: lần chụp có một trong " +
      "các lớp ấy cũng khớp (KẾ HOẠCH §10.12)",
    example: "person,teddy bear",
  })
  @IsOptional()
  @Transform(listOf)
  @IsArray()
  @ArrayMaxSize(LABELS_MAX)
  @Matches(LABEL, { each: true })
  labels?: string[];

  @ApiPropertyOptional({ description: "Chỉ lần chụp của board này", example: "sr-30eda01e4630" })
  @IsOptional()
  @Matches(DEVICE_ID)
  deviceId?: string;

  @ApiPropertyOptional({ enum: CaptureMode, enumName: "CaptureMode", description: "PHOTO: ảnh; JOURNAL: mục nhật ký có lời ghi chú", example: "JOURNAL" })
  @IsOptional()
  @IsEnum(CaptureMode)
  mode?: CaptureMode;

  @ApiPropertyOptional({ description: "Chỉ lần chụp có ít nhất một khung của lớp này, tên tiếng Anh như model đặt", example: "person" })
  @IsOptional()
  @Matches(LABEL)
  label?: string;

  @ApiPropertyOptional({ description: "Chỉ lần chụp do phiên bản ảnh thị giác này nhận diện", example: "vis-238be802" })
  @IsOptional()
  @Matches(VISION_VERSION)
  vision?: string;

  @ApiPropertyOptional({
    enum: CAPTURE_QUALITIES,
    description: "SHORT: ảnh board chấm chưa đạt; OK: ảnh đạt; ảnh không được chấm không vào lựa chọn nào (KẾ HOẠCH §3.19)",
    example: "SHORT",
  })
  @IsOptional()
  @IsIn(CAPTURE_QUALITIES)
  quality?: CaptureQuality;

  @ApiPropertyOptional({ description: "Mã một loại việc: chỉ lần chụp của các lượt làm việc ấy; NONE: chỉ lần chụp chưa gắn việc nào (KẾ HOẠCH §10.17)", example: "bon_phan" })
  @IsOptional()
  @Matches(ACTIVITY)
  activity?: string;

  @ApiPropertyOptional({ description: "Ngày đầu, theo múi giờ của hệ, đọc trên giờ chụp (không rõ thì giờ nhận)", example: "2026-12-01" })
  @IsOptional()
  @Matches(ISO_DAY)
  from?: string;

  @ApiPropertyOptional({ description: "Ngày cuối, tính cả ngày ấy, theo múi giờ của hệ", example: "2026-12-04" })
  @IsOptional()
  @Matches(ISO_DAY)
  to?: string;
}

export class ListCapturesDto extends IntersectionType(CursorPageDto, CaptureFilterDto) {}

export class CaptureBoxView {
  @ApiProperty({ description: "Tên lớp như model đặt, tiếng Anh; web đổi sang tiếng Việt", example: "person" })
  name!: string;

  @ApiProperty({ minimum: 0, maximum: 1000, description: "Điểm của khung, phần nghìn", example: 812 })
  scorePermille!: number;

  @ApiProperty({ description: "Góc thứ nhất, điểm ảnh trong ảnh width × height mà detect chạy; hai góc có thể đảo nhau", example: 40 })
  x1!: number;

  @ApiProperty({ description: "Góc thứ nhất, điểm ảnh theo chiều dọc", example: 120 })
  y1!: number;

  @ApiProperty({ description: "Góc thứ hai, điểm ảnh theo chiều ngang", example: 210 })
  x2!: number;

  @ApiProperty({ description: "Góc thứ hai, điểm ảnh theo chiều dọc", example: 480 })
  y2!: number;
}

export class CaptureQualityView {
  @ApiProperty({ description: "Ảnh qua mọi luật của phép kiểm", example: false })
  ok!: boolean;

  @ApiProperty({
    enum: QUALITY_REASONS,
    isArray: true,
    description: "Lý do chưa đạt theo thứ tự luật: tối, chói, mờ, không thấy vật, vật quá nhỏ, vật bị cắt mép",
    example: ["DARK"],
  })
  reasons!: QualityReason[];

  @ApiProperty({ minimum: 0, maximum: 255, description: "Độ sáng trung bình của khung detect chạy", example: 124 })
  brightness!: number;

  @ApiProperty({ minimum: 0, maximum: 1000, description: "Phần nghìn số điểm cháy sáng", example: 13 })
  brightPermille!: number;

  @ApiProperty({ minimum: 0, description: "Độ nét, phương sai của Laplacian", example: 126 })
  sharpness!: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 1000, description: "Phần nghìn diện tích ảnh khung lớn nhất phủ; vắng khi không có khung", example: 214 })
  mainPermille?: number;
}

export class EntryActionView {
  @ApiProperty({ enum: ActionKind, enumName: "ActionKind", description: "PHOTO: chụp ảnh; NOTE: ghi chú bằng lời", example: "PHOTO" })
  kind!: ActionKind;

  @ApiProperty({ type: [String], description: "Tên lớp của các vật ảnh này đòi lúc ấy; trống là không đòi", example: ["person"] })
  objects!: string[];

  @ApiProperty({ description: "Đã làm xong: có ảnh đạt, hay có lời ghi chú; false khi bỏ qua, dừng giữa chừng hay chưa ảnh nào đạt", example: true })
  ok!: boolean;

  @ApiProperty({ description: "Đã chụp hay ghi bao nhiêu lần", example: 2 })
  tries!: number;
}

export class EntryShotView {
  @ApiProperty({ format: "uuid", description: "Mã lần chụp", example: "0b8f1c3e-7d2a-4f6b-9a1e-3c5d7e9f1a2b" })
  id!: string;

  @ApiPropertyOptional({ nullable: true, description: "Đáp hành động thứ mấy của việc, đếm từ 0; null khi không đáp hành động nào", example: 0 })
  step!: number | null;

  @ApiProperty({ format: "date-time", description: "Giờ chụp, như listedAt của lần chụp", example: "2026-12-17T08:26:29.500Z" })
  listedAt!: string;

  @ApiPropertyOptional({ nullable: true, description: "Đường tới ảnh, như imageLink của lần chụp; null khi không có ảnh hay ảnh chưa tới", example: null })
  imageLink!: string | null;

  @ApiProperty({ description: "Ảnh còn đang tới", example: false })
  imageComing!: boolean;

  @ApiProperty({ description: "Độ dài lời ghi chú của lần ấy, ms; 0 khi không có", example: 0 })
  noteMs!: number;

  @ApiPropertyOptional({ nullable: true, description: "Ảnh có đạt theo luật của việc không; null khi không được chấm", example: true })
  ok!: boolean | null;
}

export class CaptureEntryView {
  @ApiProperty({ format: "uuid", description: "Mã lượt làm việc", example: "7c9e6679-7425-40de-944b-e07fc1f90ae7" })
  id!: string;

  @ApiPropertyOptional({ format: "uuid", nullable: true, description: "Loại việc; null khi loại ấy đã xoá", example: "5d2c7b1a-3e4f-4a6b-8c9d-1e2f3a4b5c6d" })
  activityId!: string | null;

  @ApiProperty({ description: "Tên loại việc của lượt ấy", example: "Bón phân" })
  name!: string;

  @ApiProperty({ description: "true khi board dẫn lượt ấy; false khi người gắn tay, và chỉ lần chụp ấy mới bỏ gắn được", example: true })
  guided!: boolean;

  @ApiProperty({ enum: EntryState, enumName: "EntryState", description: "Lượt đã đóng thế nào; OPEN là chưa có bản ghi đóng lượt", example: "DONE" })
  state!: EntryState;

  @ApiPropertyOptional({ nullable: true, description: "Lần chụp này đáp hành động thứ mấy của việc, đếm từ 0; null khi gắn tay", example: 0 })
  step!: number | null;

  @ApiPropertyOptional({ nullable: true, description: "Lần thứ mấy của hành động ấy; null khi gắn tay", example: 1 })
  attempt!: number | null;

  @ApiProperty({ type: [EntryActionView], description: "Từng hành động của việc lúc ấy, theo thứ tự, đã làm hay còn thiếu; trống khi gắn tay" })
  actions!: EntryActionView[];

  @ApiProperty({ type: [EntryShotView], description: "Mọi lần chụp và ghi chú của lượt theo thứ tự thời gian, kể cả lần chưa đạt; trống khi gắn tay" })
  shots!: EntryShotView[];
}

export class CaptureDeviceView {
  @ApiProperty({ description: "Mã board đã chụp", example: "sr-30eda01e4630" })
  deviceId!: string;

  @ApiPropertyOptional({ nullable: true, description: "Tên dễ nhớ của board, nếu có", example: "Board C phòng khách" })
  name!: string | null;
}

export class NoteSpeakerView {
  @ApiPropertyOptional({ nullable: true, description: "Mã người được gọi tên; null là Không rõ: không người nào của board đủ gần", example: "spk_012" })
  code!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Tên người ấy; null khi Không rõ hay giọng đã bị xoá", example: "Lan" })
  name!: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "Cosine cao nhất với dấu giọng của người dùng board, -1 tới 1; null khi board chưa ai có dấu giọng",
    example: 0.71,
  })
  score!: number | null;
}

export class CaptureView {
  @ApiProperty({ format: "uuid", description: "Mã lần chụp", example: "0b8f1c3e-7d2a-4f6b-9a1e-3c5d7e9f1a2b" })
  id!: string;

  @ApiProperty({ type: CaptureDeviceView, description: "Board đã chụp" })
  device!: CaptureDeviceView;

  @ApiProperty({ description: "Lượt khởi động của board lúc chụp", example: 286 })
  boot!: number;

  @ApiProperty({ description: "Số thứ tự của lần chụp trong lượt khởi động ấy", example: 2 })
  captureSeq!: number;

  @ApiProperty({ enum: CaptureMode, enumName: "CaptureMode", description: "PHOTO: ảnh; JOURNAL: mục nhật ký có lời ghi chú", example: "PHOTO" })
  mode!: CaptureMode;

  @ApiPropertyOptional({ format: "date-time", nullable: true, description: "Giờ chụp, UTC; null khi lượt khởi động ấy chưa từng có giờ", example: "2026-12-04T08:26:29.500Z" })
  takenAt!: string | null;

  @ApiProperty({
    enum: CaptureClock,
    enumName: "CaptureClock",
    description: "Giờ chụp lấy từ đâu: BOARD là đồng hồ của board, RECEIVED suy từ lúc bản ghi tới, RUN suy từ một lần chụp có giờ cùng lượt khởi động, UNKNOWN là không rõ (KẾ HOẠCH §3.19, §10.5)",
    example: "BOARD",
  })
  clock!: CaptureClock;

  @ApiProperty({ format: "date-time", description: "Giờ chụp; không rõ thì ngay trước lần chụp có giờ sớm nhất của một lượt sau, hay lúc bản ghi tới: thứ tự của danh sách", example: "2026-12-04T08:26:29.500Z" })
  listedAt!: string;

  @ApiProperty({ format: "date-time", description: "Lúc bản ghi đầu tiên của lần chụp tới api, UTC", example: "2026-12-04T08:26:31.910Z" })
  receivedAt!: string;

  @ApiProperty({ description: "Lần chụp tới từ thẻ sau khi mất mạng, không tới ngay lúc chụp", example: false })
  late!: boolean;

  @ApiPropertyOptional({
    nullable: true,
    description:
      "Đường tới ảnh đầy đủ sau gốc của api, mang chữ ký có hạn, mở được không cần token; null khi lần chụp không có ảnh hay ảnh chưa " +
      "tới (imageComing)",
    example: "/captures/0b8f1c3e-7d2a-4f6b-9a1e-3c5d7e9f1a2b/image?exp=1796360400&sig=Qm9hcmQgQw",
  })
  imageLink!: string | null;

  @ApiProperty({
    description: "Bản ghi đã tới mà ảnh chưa: board đang gửi, hay còn giữ ảnh trên thẻ và sẽ gửi bù (KẾ HOẠCH §10.6)",
    example: false,
  })
  imageComing!: boolean;

  @ApiPropertyOptional({
    nullable: true,
    description: "Đường tới lời ghi chú WAV, như imageLink; null khi không có ghi chú hay ghi chú chưa tới (noteComing)",
    example: null,
  })
  noteLink!: string | null;

  @ApiProperty({ description: "Bản ghi đã tới mà lời ghi chú chưa, như imageComing", example: false })
  noteComing!: boolean;

  @ApiProperty({ description: "Độ dài lời ghi chú, ms; 0 khi không có", example: 4200 })
  noteMs!: number;

  @ApiPropertyOptional({ nullable: true, description: "Chữ của lời ghi chú; null khi service asr chưa nghe nó", example: null })
  noteText!: string | null;

  @ApiPropertyOptional({
    type: () => NoteSpeakerView,
    nullable: true,
    description: "Người nói của lời ghi chú (KẾ HOẠCH §10.18); null khi chưa chấm, chưa có lời ghi chú, hay service speaker tắt",
  })
  noteSpeaker!: NoteSpeakerView | null;

  @ApiProperty({
    format: "uuid",
    description: "Lần chụp giữ lời ghi chú ở các trường note: chính nó, hay lần ghi chú của cùng lượt làm việc, để sửa phụ đề đúng chỗ",
    example: "0b8f1c3e-7d2a-4f6b-9a1e-3c5d7e9f1a2b",
  })
  noteId!: string;

  @ApiPropertyOptional({ nullable: true, description: "Bề ngang của ảnh detect chạy trên đó, điểm ảnh; null khi detect không chạy", example: 384 })
  width!: number | null;

  @ApiPropertyOptional({ nullable: true, description: "Chiều cao của ảnh ấy, điểm ảnh", example: 512 })
  height!: number | null;

  @ApiPropertyOptional({ nullable: true, description: "detect mất bao lâu trên board, ms", example: 1840 })
  detectMs!: number | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "Phiên bản ảnh thị giác đã nhận diện; trống khi detect không chạy hay lần gửi bù không biết chắc",
    example: "vis-238be802",
  })
  visionVersion!: string | null;

  @ApiProperty({ type: [CaptureBoxView], description: "Các khung detect tìm thấy, điểm cao trước" })
  boxes!: CaptureBoxView[];

  @ApiPropertyOptional({ type: CaptureQualityView, nullable: true, description: "Phép kiểm ảnh vừa chụp của board; null khi ảnh không được chấm" })
  quality!: CaptureQualityView | null;

  @ApiPropertyOptional({ type: CaptureEntryView, nullable: true, description: "Lượt làm việc lần chụp này thuộc về; null khi chưa gắn việc" })
  entry!: CaptureEntryView | null;
}

export class TranscriptSegmentView {
  @ApiProperty({ description: "Lúc từ đầu của câu bắt đầu, ms từ đầu bản thu", example: 1200 })
  startMs!: number;

  @ApiProperty({ description: "Lúc từ cuối của câu hết, ms từ đầu bản thu", example: 4350 })
  endMs!: number;

  @ApiProperty({
    description:
      "Chữ của một câu phụ đề, tối đa hai dòng cách nhau bằng ký tự xuống dòng; dấu cách không ngắt (U+00A0) nối các từ của một tên " +
      "riêng hay một từ ghép",
    example: "Lúa phía đông đã trổ đều,\nmai đặt bẫy chuột ở bờ bắc.",
  })
  text!: string;
}

export class TranscriptWordView {
  @ApiProperty({ description: "Đầu từ, ms từ đầu bản thu", example: 1200 })
  startMs!: number;

  @ApiProperty({ description: "Cuối từ, ms từ đầu bản thu", example: 1480 })
  endMs!: number;

  @ApiProperty({ description: "Từ như phụ đề hiện nó, có dấu câu và viết hoa", example: "Lúa" })
  word!: string;

  @ApiProperty({ description: "Thứ tự của câu chứa từ trong segments, đếm từ 0", example: 0 })
  segment!: number;
}

export class TranscriptView {
  @ApiProperty({
    description: "Cả lời, các câu nối nhau bằng dấu cách thường, là chữ mà ô tìm đọc",
    example: "Lúa phía đông đã trổ đều, mai đặt bẫy chuột ở bờ bắc.",
  })
  text!: string;

  @ApiProperty({
    enum: ["ASR", "PHRASE", "PERSON"],
    description: "Chữ từ đâu: ASR là máy nghe, PHRASE là câu mẫu căn vào tiếng, PERSON là người đã sửa (KẾ HOẠCH §10.8)",
    example: "ASR",
  })
  source!: "ASR" | "PHRASE" | "PERSON";

  @ApiProperty({ description: "Model sinh chữ và mốc, ghim bản", example: "vinai/PhoWhisper-large@b9136a44b5f2ca664bd0b8f74baecf1715f6eeeb+int8_float16" })
  model!: string;

  @ApiProperty({ type: [TranscriptSegmentView], description: "Các câu phụ đề theo thời gian" })
  segments!: TranscriptSegmentView[];

  @ApiProperty({ type: [TranscriptWordView], description: "Từng từ với mốc riêng và câu chứa nó" })
  words!: TranscriptWordView[];
}

export class CaptureDetailView extends CaptureView {
  @ApiProperty({ description: "Cỡ ảnh đầy đủ, byte; 0 khi không có ảnh", example: 162169 })
  imageBytes!: number;

  @ApiProperty({ description: "Cỡ lời ghi chú, byte; 0 khi không có", example: 134444 })
  noteBytes!: number;

  @ApiProperty({ description: "Số hop tiếng bị bỏ lúc ghi lời ghi chú vì thẻ chậm", example: 0 })
  noteDropped!: number;

  @ApiPropertyOptional({
    type: "object",
    additionalProperties: true,
    nullable: true,
    description: "Lần đọc cảm biến mới nhất lúc chụp, đúng như bản ghi mang (khuôn sensors): GPS, hồng ngoại, IMU, ADC",
  })
  sensors!: object | null;

  @ApiPropertyOptional({ type: TranscriptView, nullable: true, description: "Chữ của lời ghi chú có mốc giây, như phụ đề; null khi chưa có (KẾ HOẠCH §10.8)" })
  transcript!: TranscriptView | null;
}

export class CapturePageView {
  @ApiProperty({ type: [CaptureView], description: "Một trang lần chụp, mới trước" })
  rows!: CaptureView[];

  @ApiProperty({ description: "Số lần chụp khớp bộ lọc", example: 16 })
  total!: number;

  @ApiProperty({ description: "false khi đếm dừng ở trần và tổng thật lớn hơn", example: true })
  totalIsExact!: boolean;

  @ApiPropertyOptional({ nullable: true, description: "Con trỏ của trang sau; null khi hết", example: null })
  next!: string | null;
}

export class CaptureModeCountsView {
  @ApiProperty({ description: "Số ảnh", example: 14 })
  PHOTO!: number;

  @ApiProperty({ description: "Số mục nhật ký", example: 2 })
  JOURNAL!: number;
}

export class CaptureQualityCountsView {
  @ApiProperty({ description: "Số ảnh chưa đạt", example: 3 })
  SHORT!: number;

  @ApiProperty({ description: "Số ảnh đạt", example: 12 })
  OK!: number;
}

export class CaptureActivityCountView {
  @ApiProperty({ description: "Mã loại việc, hay NONE cho lần chụp chưa gắn việc", example: "bon_phan" })
  key!: string;

  @ApiPropertyOptional({ nullable: true, description: "Tên của lượt mới nhất mang mã ấy; null với NONE", example: "Bón phân" })
  name!: string | null;

  @ApiProperty({ description: "Số lần chụp", example: 10 })
  count!: number;
}

export class CaptureBoardCountView {
  @ApiProperty({ description: "Mã board", example: "sr-30eda01e4630" })
  deviceId!: string;

  @ApiPropertyOptional({ nullable: true, description: "Tên dễ nhớ của board, nếu có", example: "Board C phòng khách" })
  name!: string | null;

  @ApiProperty({ description: "Số lần chụp, hay số lần chụp và mẫu còn chờ tệp", example: 3 })
  count!: number;
}

export class CaptureCountsView {
  @ApiProperty({ description: "Số lần chụp khớp mọi bộ lọc", example: 16 })
  total!: number;

  @ApiProperty({ description: "Số khung trong các lần chụp ấy", example: 41 })
  boxes!: number;

  @ApiProperty({ type: CaptureModeCountsView, description: "Số lần chụp mỗi loại, theo các bộ lọc khác" })
  modes!: CaptureModeCountsView;

  @ApiProperty({ type: CaptureQualityCountsView, description: "Số ảnh chưa đạt và đạt, theo các bộ lọc khác; ảnh không được chấm không tính" })
  qualities!: CaptureQualityCountsView;

  @ApiProperty({ type: [CaptureActivityCountView], description: "Số lần chụp của từng loại việc và chưa gắn việc, theo các bộ lọc khác, nhiều trước" })
  activities!: CaptureActivityCountView[];

  @ApiProperty({
    type: "object",
    additionalProperties: { type: "integer" },
    description: "Số lần chụp có lớp ấy, theo các bộ lọc khác; chỉ lớp đã gặp",
    example: { person: 9, cup: 2 },
  })
  labels!: Record<string, number>;

  @ApiProperty({
    type: "object",
    additionalProperties: { type: "integer" },
    description: "Số lần chụp của mỗi phiên bản ảnh thị giác, theo các bộ lọc khác; không gồm lần chụp chưa rõ phiên bản",
    example: { "vis-238be802": 35 },
  })
  versions!: Record<string, number>;

  @ApiProperty({ type: [CaptureBoardCountView], description: "Board có lần chụp, theo các bộ lọc khác, nhiều trước" })
  devices!: CaptureBoardCountView[];

  @ApiProperty({
    type: [CaptureBoardCountView],
    description: "Board có lần chụp đã tới mà ảnh hay ghi chú chưa, board còn gửi bù: việc treo của danh sách",
  })
  waiting!: CaptureBoardCountView[];
}

export class CaptureMediaDto {
  @ApiProperty({ description: "Hạn của đường, giờ Unix tính bằng giây", example: 1796360400 })
  @Matches(/^\d{1,12}$/)
  exp!: string;

  @ApiProperty({ description: "Chữ ký HMAC của đường và hạn, base64url", example: "Qm9hcmQgQw" })
  @Matches(/^[A-Za-z0-9_-]{1,64}$/)
  sig!: string;
}

export class DeleteCapturesDto {
  @ApiProperty({ type: [String], description: "Mã các lần chụp cần xoá hẳn, tối đa 500 một lô", example: ["5b1f2c3d-4e5f-4a6b-8c9d-0e1f2a3b4c5d"] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BATCH_MAX)
  @IsUUID("all", { each: true })
  ids!: string[];
}

export class DeletedCapturesView {
  @ApiProperty({ description: "Số lần chụp đã xoá; mã ngoài phạm vi hay đã mất thì không tính", example: 3 })
  deleted!: number;
}

export class EditTranscriptDto {
  @ApiProperty({
    type: [String],
    description:
      "Mọi câu phụ đề theo thứ tự, mỗi câu một phần tử: số câu tuỳ người tách và gộp. Một câu tối đa hai dòng, cách nhau bằng một ký " +
      "tự xuống dòng, và được mang dấu cách không ngắt (U+00A0)",
    example: ["Lúa phía đông đã trổ đều.", "Mai đặt bẫy chuột\nở bờ bắc."],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(TRANSCRIPT_SEGMENTS_MAX)
  @IsString({ each: true })
  @Matches(CUE_TEXT, { each: true })
  @MaxLength(TRANSCRIPT_SEGMENT_TEXT_MAX, { each: true })
  texts!: string[];
}
