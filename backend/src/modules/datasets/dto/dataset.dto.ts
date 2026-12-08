import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { DatasetRole, DatasetUseTarget, JobStatus, PhraseKind, SampleSource, TextSource } from "@prisma/client";
import { Transform, Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from "class-validator";

import { OffsetPageDto } from "../../../common/dto/pagination.dto.js";

const SEARCH_MAX = 64;
const NOTE_MAX = 200;
const LIST_MAX = 200;
const ID_EXAMPLE = "6c2a4e8f-1b3d-4f5a-9c7e-0d2b4f6a8c1e";
// The folder <name>_v<N> a worker copies it to must fit srworker.materialize.FOLDER.
export const DATASET_NAME = /^[a-z][a-z0-9_]{0,39}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const DATASET_STATES = ["FROZEN", "WITHDRAWN"] as const;
export type DatasetState = (typeof DATASET_STATES)[number];

/** The folder a worker copies a dataset to under raw/app/, <name>_v<N> (KEHOACH 10.9). */
export function folderOf(name: string, version: number): string {
  return `${name}_v${version}`;
}

const squeezed = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim().replace(/\s+/g, " ") : value);

export class DatasetRuleDto {
  @ApiProperty({ description: "Tên của dataset, chữ thường, số và gạch dưới; cùng tên là phiên bản kế", example: "wake_home" })
  @Matches(DATASET_NAME)
  name!: string;

  @ApiPropertyOptional({ maxLength: NOTE_MAX, description: "Ghi chú: dataset này dùng làm gì", example: "Mẫu vừng ơi của cả nhà, để chỉnh ngưỡng" })
  @IsOptional()
  @Transform(squeezed)
  @IsString()
  @MaxLength(NOTE_MAX)
  note?: string;

  @ApiPropertyOptional({ enum: PhraseKind, enumName: "PhraseKind", isArray: true, description: "Chỉ mẫu của câu loại này; trống là mọi loại", example: ["WAKE"] })
  @IsOptional()
  @IsArray()
  @IsEnum(PhraseKind, { each: true })
  kinds?: PhraseKind[];

  @ApiPropertyOptional({ type: [String], maxItems: LIST_MAX, description: "Chỉ mẫu của các câu này; trống là mọi câu", example: [ID_EXAMPLE] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(LIST_MAX)
  @IsUUID("all", { each: true })
  phraseIds?: string[];

  @ApiPropertyOptional({ type: [String], maxItems: LIST_MAX, description: "Chỉ mẫu của những người nói này; trống là mọi người", example: [ID_EXAMPLE] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(LIST_MAX)
  @IsUUID("all", { each: true })
  speakerIds?: string[];

  @ApiPropertyOptional({ enum: SampleSource, enumName: "SampleSource", isArray: true, description: "Chỉ mẫu từ các nguồn này; trống là mọi nguồn", example: ["BROWSER"] })
  @IsOptional()
  @IsArray()
  @IsEnum(SampleSource, { each: true })
  sources?: SampleSource[];

  @ApiPropertyOptional({ description: "Chỉ mẫu thu từ ngày này, theo múi giờ của hệ", example: "2026-12-01" })
  @IsOptional()
  @Matches(DAY)
  from?: string;

  @ApiPropertyOptional({ description: "Chỉ mẫu thu tới hết ngày này, theo múi giờ của hệ", example: "2026-12-05" })
  @IsOptional()
  @Matches(DAY)
  to?: string;

  @ApiPropertyOptional({ minimum: 0, maximum: 0.5, description: "Tỉ lệ người nói vào val; trống là DATASET_VAL_SHARE", example: 0.1 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(0.5)
  valShare?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 1, description: "Tỉ lệ người nói vào test; trống là DATASET_TEST_SHARE; 1 là dataset chỉ để thử", example: 0.2 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1)
  testShare?: number;
}

export class ListDatasetsDto extends OffsetPageDto {
  @ApiPropertyOptional({ maxLength: SEARCH_MAX, description: "Tìm trong tên và ghi chú, không phân biệt dấu", example: "wake" })
  @IsOptional()
  @IsString()
  @MaxLength(SEARCH_MAX)
  search?: string;

  @ApiPropertyOptional({ enum: DATASET_STATES, description: "FROZEN: dựng được; WITHDRAWN: đã rút vì xoá giọng", example: "FROZEN" })
  @IsOptional()
  @IsIn(DATASET_STATES)
  state?: DatasetState;
}

export class ListDatasetItemsDto extends OffsetPageDto {
  @ApiPropertyOptional({ enum: DatasetRole, enumName: "DatasetRole", description: "Chỉ bản thu của vai này", example: "TEST" })
  @IsOptional()
  @IsEnum(DatasetRole)
  role?: DatasetRole;

  @ApiPropertyOptional({ description: "Chỉ bản thu của người nói mã spk_NNN này", example: "spk_003" })
  @IsOptional()
  @Matches(/^spk_\d{3,}$/)
  speaker?: string;
}

export class RoleCountView {
  @ApiProperty({ enum: DatasetRole, enumName: "DatasetRole", description: "Vai: TRAIN học, VAL kiểm, TEST thử", example: "TRAIN" })
  role!: DatasetRole;

  @ApiProperty({ description: "Số bản thu", example: 120 })
  items!: number;

  @ApiProperty({ description: "Số người nói", example: 4 })
  speakers!: number;

  @ApiProperty({ description: "Tổng độ dài, giây", example: 312.5 })
  seconds!: number;
}

export class LeftOutView {
  @ApiProperty({
    description:
      "Lý do: NO_CONSENT người nói không còn phiếu học hay thử; ROLE_NOT_ALLOWED phiếu nay không cho vai cũ của họ; " +
      "NO_LABEL mẫu không có câu mẫu hay chữ người sửa; DUPLICATE cùng tệp với một bản đã lấy",
    example: "NO_CONSENT",
  })
  reason!: string;

  @ApiProperty({ description: "Số bản thu bị bỏ vì lý do ấy", example: 3 })
  items!: number;
}

export class DatasetSpeakerView {
  @ApiProperty({ description: "Mã spk_NNN", example: "spk_003" })
  code!: string;

  @ApiPropertyOptional({ format: "uuid", nullable: true, description: "Mã người nói trong sổ; null khi không còn dòng nào", example: ID_EXAMPLE })
  speakerId!: string | null;

  @ApiPropertyOptional({ enum: DatasetRole, enumName: "DatasetRole", nullable: true, description: "Vai của người nói; null khi bị bỏ", example: "TEST" })
  role!: DatasetRole | null;

  @ApiProperty({ description: "Vai giữ từ phiên bản trước của cùng tên", example: false })
  kept!: boolean;

  @ApiPropertyOptional({ nullable: true, description: "Lý do bị bỏ, như ở leftOut", example: null })
  reason!: string | null;

  @ApiProperty({ description: "Số bản thu", example: 30 })
  items!: number;

  @ApiProperty({ description: "Tổng độ dài, giây", example: 78.2 })
  seconds!: number;
}

export class DatasetPreviewView {
  @ApiProperty({ description: "Tên", example: "wake_home" })
  name!: string;

  @ApiProperty({ description: "Phiên bản sẽ đóng băng", example: 2 })
  version!: number;

  @ApiProperty({ description: "Thư mục dưới raw/app/ và trong bucket datasets", example: "wake_home_v2" })
  folder!: string;

  @ApiProperty({ description: "Tỉ lệ người nói vào val", example: 0.1 })
  valShare!: number;

  @ApiProperty({ description: "Tỉ lệ người nói vào test", example: 0.2 })
  testShare!: number;

  @ApiProperty({ type: [RoleCountView], description: "Số bản thu, người nói và giây của từng vai, theo thứ tự TRAIN, VAL, TEST" })
  roles!: RoleCountView[];

  @ApiProperty({ type: [DatasetSpeakerView], description: "Mỗi người nói khớp bộ lọc: vai, hay lý do bị bỏ" })
  speakers!: DatasetSpeakerView[];

  @ApiProperty({ type: [LeftOutView], description: "Bản thu khớp bộ lọc mà không vào, theo lý do" })
  leftOut!: LeftOutView[];

  @ApiProperty({ type: [String], description: "Các board thu bản thu của test: board là phòng của luật chia (KẾ HOẠCH §1.3)", example: ["sr-30eda01e4630"] })
  testBoards!: string[];

  @ApiProperty({
    description: "true khi mọi board của test cũng góp bản thu vào train hay val: Đóng băng bị từ chối với DATASET_ROOM_SEEN (KẾ HOẠCH §1.3)",
    example: false,
  })
  roomSeen!: boolean;
}

export class DatasetBuildView {
  @ApiProperty({ format: "uuid", description: "Mã job dựng", example: ID_EXAMPLE })
  jobId!: string;

  @ApiProperty({ enum: JobStatus, enumName: "JobStatus", description: "Trạng thái job", example: "DONE" })
  status!: JobStatus;

  @ApiPropertyOptional({ nullable: true, description: "Máy chạy, nơi có bản chép ở raw/app/", example: "dev-pc" })
  host!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Lý do khi không xong, như SHA256_MISMATCH, OBJECT_MISSING", example: null })
  reason!: string | null;

  @ApiProperty({ format: "date-time", description: "Lúc xếp, giờ UTC", example: "2026-12-05T08:00:00.000Z" })
  createdAt!: string;

  @ApiPropertyOptional({ format: "date-time", nullable: true, description: "Lúc xong, giờ UTC", example: "2026-12-05T08:01:10.000Z" })
  finishedAt!: string | null;
}

export class DatasetPersonView {
  @ApiProperty({ format: "uuid", description: "Mã tài khoản", example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ description: "Tên", example: "Kỹ sư A" })
  name!: string;
}

export class DatasetRowView {
  @ApiProperty({ format: "uuid", description: "Mã dataset", example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ description: "Tên", example: "wake_home" })
  name!: string;

  @ApiProperty({ description: "Phiên bản", example: 2 })
  version!: number;

  @ApiProperty({ description: "Thư mục dưới raw/app/ và trong bucket datasets", example: "wake_home_v2" })
  folder!: string;

  @ApiPropertyOptional({ nullable: true, description: "Ghi chú", example: "Mẫu vừng ơi của cả nhà" })
  note!: string | null;

  @ApiProperty({ description: "Số bản thu", example: 180 })
  items!: number;

  @ApiProperty({ description: "Số người nói", example: 6 })
  speakers!: number;

  @ApiProperty({ description: "Tổng độ dài, giây", example: 470.1 })
  seconds!: number;

  @ApiProperty({ type: [RoleCountView], description: "Từng vai, theo thứ tự TRAIN, VAL, TEST" })
  roles!: RoleCountView[];

  @ApiPropertyOptional({ type: DatasetPersonView, nullable: true, description: "Người đóng băng" })
  createdBy!: DatasetPersonView | null;

  @ApiProperty({ format: "date-time", description: "Lúc đóng băng, giờ UTC", example: "2026-12-05T07:55:00.000Z" })
  createdAt!: string;

  @ApiPropertyOptional({ format: "date-time", nullable: true, description: "Lúc rút vì xoá giọng; null khi còn dựng được", example: null })
  withdrawnAt!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Mã người nói có giọng bị xoá làm dataset rút", example: null })
  withdrawnSpeaker!: string | null;

  @ApiPropertyOptional({ type: DatasetBuildView, nullable: true, description: "Lần dựng mới nhất" })
  lastBuild!: DatasetBuildView | null;
}

export class DatasetPageView {
  @ApiProperty({ type: [DatasetRowView], description: "Các dataset của trang, mới trước" })
  rows!: DatasetRowView[];

  @ApiProperty({ description: "Số dataset khớp bộ lọc", example: 3 })
  total!: number;
}

export class DatasetCountsView {
  @ApiProperty({ description: "Mọi dataset", example: 3 })
  all!: number;

  @ApiProperty({ description: "Dataset dựng được", example: 2 })
  FROZEN!: number;

  @ApiProperty({ description: "Dataset đã rút", example: 1 })
  WITHDRAWN!: number;
}

export class RulePhraseView {
  @ApiProperty({ format: "uuid", description: "Mã câu", example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ description: "Chữ của câu", example: "vừng ơi" })
  text!: string;
}

export class RuleSpeakerView {
  @ApiProperty({ format: "uuid", description: "Mã người nói trong sổ", example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ description: "Mã spk_NNN", example: "spk_003" })
  code!: string;
}

export class DatasetRuleView {
  @ApiProperty({ enum: PhraseKind, enumName: "PhraseKind", isArray: true, description: "Loại câu; trống là mọi loại", example: ["WAKE"] })
  kinds!: PhraseKind[];

  @ApiProperty({ type: [RulePhraseView], description: "Các câu; trống là mọi câu" })
  phrases!: RulePhraseView[];

  @ApiProperty({ type: [RuleSpeakerView], description: "Những người nói; trống là mọi người" })
  speakers!: RuleSpeakerView[];

  @ApiProperty({ enum: SampleSource, enumName: "SampleSource", isArray: true, description: "Nguồn; trống là mọi nguồn", example: ["BROWSER"] })
  sources!: SampleSource[];

  @ApiPropertyOptional({ nullable: true, description: "Từ ngày", example: "2026-12-01" })
  from!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Tới hết ngày", example: null })
  to!: string | null;
}

/** What a dataset gives one model it may teach, and whether its "Dùng để học" flag is on (KEHOACH 10.9). */
export class DatasetUseView {
  @ApiProperty({ enum: DatasetUseTarget, enumName: "DatasetUseTarget", description: "Mô hình học dataset: Lệnh, hay wake của một câu đánh thức", example: "WAKE" })
  target!: DatasetUseTarget;

  @ApiProperty({ type: String, format: "uuid", nullable: true, description: "Câu đánh thức với WAKE; null với COMMAND", example: ID_EXAMPLE })
  wakeId!: string | null;

  @ApiProperty({ type: String, nullable: true, description: "Chữ của câu đánh thức; null với COMMAND", example: "vừng ơi" })
  wake!: string | null;

  @ApiProperty({ description: "Đang bật: bấm Huấn luyện lại mô hình ấy thì chuỗi lấy cả dataset này", example: true })
  on!: boolean;

  @ApiProperty({ description: "Số bản thu dataset góp cho mô hình ấy: mọi bản thu của nó, chia theo luật của nhánh", example: 420 })
  items!: number;

  @ApiProperty({ description: "Bản thu đọc đúng câu: câu đánh thức ấy với WAKE, câu lệnh với COMMAND", example: 120 })
  said!: number;

  @ApiProperty({ description: "Bản thu câu gần giống của câu đánh thức ấy, thành mẫu âm khó; 0 với COMMAND", example: 30 })
  near!: number;

  @ApiPropertyOptional({ type: DatasetPersonView, nullable: true, description: "Người bật; null khi đang tắt" })
  by!: DatasetPersonView | null;

  @ApiProperty({ type: String, format: "date-time", nullable: true, description: "Giờ bật; null khi đang tắt", example: "2026-12-08T09:30:00.000Z" })
  at!: string | null;

  @ApiProperty({
    type: Boolean,
    nullable: true,
    description:
      "Bật dataset này cùng các dataset đang bật cho mô hình ấy thì mọi board của tập thử cũng góp vào tập học (luật phòng §1.3): " +
      "bước ghép sẽ dừng chuỗi; null khi không máy nào đang sống có chuỗi ghép cho mô hình ấy",
    example: false,
  })
  roomSeen!: boolean | null;

  @ApiProperty({ type: [String], description: "Các board của tập thử khi ghép như thế", example: ["sr-30eda01e4630"] })
  testBoards!: string[];
}

export class SetDatasetUsesDto {
  @ApiProperty({ description: "Bật cho Lệnh: Huấn luyện lại mô hình lệnh lấy dataset này", example: true })
  @IsBoolean()
  command!: boolean;

  @ApiProperty({
    type: [String],
    maxItems: LIST_MAX,
    description: "Các câu đánh thức bật cho wake, mỗi câu phải có bản thu trong dataset; câu không nêu thì tắt",
    example: [ID_EXAMPLE],
  })
  @IsArray()
  @ArrayMaxSize(LIST_MAX)
  @ArrayUnique()
  @IsUUID("all", { each: true })
  wakeIds!: string[];
}

export class DatasetView extends DatasetRowView {
  @ApiProperty({ type: DatasetRuleView, description: "Bộ lọc lúc đóng băng" })
  rule!: DatasetRuleView;

  @ApiProperty({ description: "Tỉ lệ người nói vào val", example: 0.1 })
  valShare!: number;

  @ApiProperty({ description: "Tỉ lệ người nói vào test", example: 0.2 })
  testShare!: number;

  @ApiProperty({ description: "Chữ ASR chưa ai sửa được vào train", example: false })
  allowAsr!: boolean;

  @ApiProperty({ description: "sha256 của manifest", example: "9f2c4e6a8b0d1f3e5a7c9b1d3f5e7a9c1b3d5f7e9a1c3b5d7f9e1a3c5b7d9f1e" })
  manifestSha256!: string;

  @ApiProperty({ description: "Cỡ của manifest, byte", example: 48211 })
  manifestBytes!: number;

  @ApiProperty({ type: [DatasetSpeakerView], description: "Mỗi người nói của dataset với vai và số bản thu" })
  speakerRoles!: DatasetSpeakerView[];

  @ApiProperty({ type: [DatasetBuildView], description: "Các lần dựng, mới trước" })
  builds!: DatasetBuildView[];

  @ApiProperty({ type: [String], description: "Máy đã dựng xong dataset, nơi có bản chép ở raw/app/", example: ["dev-pc"] })
  machines!: string[];

  @ApiProperty({ type: [DatasetUseView], description: "Dùng để học: Lệnh trước, rồi mỗi câu đánh thức có bản thu trong dataset" })
  uses!: DatasetUseView[];
}

export class DatasetItemView {
  @ApiProperty({ description: "Mã dòng", example: "1842" })
  id!: string;

  @ApiPropertyOptional({ format: "uuid", nullable: true, description: "Mẫu gốc; null khi giọng đã xoá", example: ID_EXAMPLE })
  sampleId!: string | null;

  @ApiProperty({ description: "Tệp dưới raw/app/<thư mục>/", example: "spk_003/9f2c4e6a8b0d1f3e5a7c9b1d3f5e7a9c1b3d5f7e9a1c3b5d7f9e1a3c5b7d9f1e.wav" })
  file!: string;

  @ApiProperty({ description: "Mã spk_NNN", example: "spk_003" })
  speaker!: string;

  @ApiProperty({ enum: DatasetRole, enumName: "DatasetRole", description: "Vai của bản thu: TRAIN học, VAL kiểm, TEST thử", example: "TEST" })
  role!: DatasetRole;

  @ApiProperty({ enum: SampleSource, enumName: "SampleSource", description: "Nguồn thu của bản thu", example: "BROWSER" })
  source!: SampleSource;

  @ApiProperty({ enum: TextSource, enumName: "TextSource", description: "Nguồn chữ: PHRASE câu mẫu, PERSON người sửa, ASR máy nghe", example: "PHRASE" })
  textSource!: TextSource;

  @ApiProperty({ description: "Chữ là nhãn của bản thu", example: "vừng ơi" })
  text!: string;

  @ApiProperty({ description: "Số từ có mốc giây", example: 2 })
  timedWords!: number;

  @ApiProperty({ description: "Độ dài, mili giây", example: 2150 })
  durationMs!: number;
}

export class DatasetItemPageView {
  @ApiProperty({ type: [DatasetItemView], description: "Các bản thu của trang, theo vai, người nói rồi tệp" })
  rows!: DatasetItemView[];

  @ApiProperty({ description: "Số bản thu khớp bộ lọc", example: 180 })
  total!: number;
}
