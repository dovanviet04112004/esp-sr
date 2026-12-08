import { ApiProperty, ApiPropertyOptional, IntersectionType, PickType } from "@nestjs/swagger";
import { ImportKind, ImportWay } from "@prisma/client";
import { Transform } from "class-transformer";
import { IsBoolean, IsEnum, IsIn, IsOptional, IsString, Matches, MaxLength } from "class-validator";

import { OffsetPageDto } from "../../../common/dto/pagination.dto.js";
import { CaptureFilterDto } from "../../captures/dto/capture.dto.js";
import { SAMPLE_LAYOUTS, type SampleLayout } from "../samples.js";

// The folder raw/import/<name>/ on every training machine (KEHOACH 10.9).
export const IMPORT_NAME = /^[a-z0-9_]{2,40}$/;
export const IMPORT_STATES = ["UPLOADING", "UNQUEUED", "WAITING", "QUEUED", "RUNNING", "CANCELLING", "DONE", "FAILED", "CANCELLED"] as const;
export type ImportState = (typeof IMPORT_STATES)[number];
const TEXT_MAX = 200;
const SEARCH_MAX = 64;
const ID_EXAMPLE = "8e1d2c3b-4a5f-4e6d-9c8b-7a6f5e4d3c2b";

const trimmed = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value);

// An https URL may run long; a Hub path pattern list stays short.
const FETCH_FROM_MAX = 500;
const FETCH_INCLUDE_MAX = 200;

export class CreateImportDto {
  @ApiProperty({ description: "Tên thư mục dưới raw/import/: chữ thường, số và gạch dưới, 2 tới 40 ký tự, không trùng", example: "tieng_on_nha_may" })
  @Matches(IMPORT_NAME)
  name!: string;

  @ApiProperty({ enum: ImportKind, enumName: "ImportKind", description: "SPEECH: lời nói; NOISE: tiếng ồn; RIR: đáp ứng xung phòng", example: "NOISE" })
  @IsEnum(ImportKind)
  kind!: ImportKind;

  @ApiProperty({ maxLength: TEXT_MAX, description: "Kho lấy từ đâu: trang tải, người giao, đường dẫn", example: "https://zenodo.org/records/1227121" })
  @Transform(trimmed)
  @IsString()
  @Matches(/\S/, { message: "source holds a word" })
  @MaxLength(TEXT_MAX)
  source!: string;

  @ApiProperty({ maxLength: TEXT_MAX, description: "Giấy phép của kho", example: "CC BY 4.0" })
  @Transform(trimmed)
  @IsString()
  @Matches(/\S/, { message: "license holds a word" })
  @MaxLength(TEXT_MAX)
  license!: string;

  @ApiProperty({
    enum: ImportWay,
    enumName: "ImportWay",
    description: "UPLOAD: tải zip lên sau; SERVER: thư mục đã chép sẵn vào raw/import/<tên>/ của máy chủ; FETCH: worker tải từ nguồn ngoài",
    example: "UPLOAD",
  })
  @IsEnum(ImportWay)
  way!: ImportWay;

  @ApiPropertyOptional({
    maxLength: FETCH_FROM_MAX,
    description: "Chỉ với FETCH: mã một bộ dữ liệu trên Hugging Face (chủ/tên), hay URL https tới một tệp zip",
    example: "doof-ferb/vlsp2020_vinai_100h",
  })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(FETCH_FROM_MAX)
  fetchFrom?: string;

  @ApiPropertyOptional({
    description: "Chỉ với FETCH: commit ghim của bộ trên Hugging Face (40 ký tự hex), hay sha256 của tệp zip (64 ký tự hex)",
    example: "3f1c6f0e5b0a4d6c9e8f7a6b5c4d3e2f1a0b9c8d",
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (typeof value === "string" ? value.trim().toLowerCase() : value))
  @Matches(/^([0-9a-f]{40}|[0-9a-f]{64})$/)
  fetchPin?: string;

  @ApiPropertyOptional({
    maxLength: FETCH_INCLUDE_MAX,
    description: "Chỉ với FETCH từ Hugging Face, không bắt buộc: mẫu đường của các tệp cần tải, cách nhau bằng dấu phẩy; trống là mọi tệp",
    example: "data/train-*",
  })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(FETCH_INCLUDE_MAX)
  fetchInclude?: string;
}

// A query string's "true" and a JSON body's true are both yes.
const yes = ({ value }: { value: unknown }) => value === true || value === "true";

/** The Nhật ký filter whose journal notes Đóng gói ghi chú packs (KEHOACH 10.9). */
export class NotesFilterDto extends PickType(CaptureFilterDto, ["search", "labels", "deviceId", "from", "to"] as const) {
  @ApiPropertyOptional({ description: "Lấy cả lời ghi chú chỉ có chữ máy nghe, chưa ai sửa", default: false, example: false })
  @IsOptional()
  @Transform(yes)
  @IsBoolean()
  withAsr?: boolean;
}

export class PackNotesDto extends IntersectionType(NotesFilterDto, PickType(CreateImportDto, ["name", "source"] as const)) {}

export class NotesCountView {
  @ApiProperty({ description: "Số lời ghi chú sẽ được đóng gói", example: 13 })
  notes!: number;

  @ApiProperty({ description: "Tổng độ dài của chúng, giây", example: 81 })
  seconds!: number;

  @ApiProperty({ description: "Số lời ghi chú bị bỏ vì chưa có chữ", example: 0 })
  noText!: number;

  @ApiProperty({ description: "Số lời ghi chú chỉ có chữ máy nghe chưa ai sửa; chỉ vào gói khi withAsr", example: 4 })
  asrOnly!: number;

  @ApiProperty({ description: "NOTES_PACK_MAX của api: quá số này thì lọc hẹp lại", example: 5000 })
  max!: number;
}

export class ListImportsDto extends OffsetPageDto {
  @ApiPropertyOptional({ maxLength: SEARCH_MAX, description: "Tìm trong tên, nguồn và giấy phép", example: "dns" })
  @IsOptional()
  @IsString()
  @MaxLength(SEARCH_MAX)
  search?: string;

  @ApiPropertyOptional({ enum: ImportKind, enumName: "ImportKind", description: "Chỉ lần nhập loại này", example: "NOISE" })
  @IsOptional()
  @IsEnum(ImportKind)
  kind?: ImportKind;

  @ApiPropertyOptional({ enum: IMPORT_STATES, description: "Chỉ lần nhập ở trạng thái này", example: "DONE" })
  @IsOptional()
  @IsIn(IMPORT_STATES)
  state?: ImportState;
}

export class ImportRejectView {
  @ApiProperty({ description: "Mẩu, đường dưới raw/", example: "import/tieng_on_nha_may/bep/01.wav" })
  item!: string;

  @ApiPropertyOptional({ nullable: true, description: "Độ dài, giây; trống khi không giải được", example: 3.2 })
  seconds!: number | null;

  @ApiProperty({ description: "Luật đầu tiên mẩu phạm: decode, silent, text, rate, duplicate", example: "silent" })
  reason!: string;
}

export class ImportView {
  @ApiProperty({ format: "uuid", description: "Mã lần nhập", example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ description: "Tên thư mục dưới raw/import/", example: "tieng_on_nha_may" })
  name!: string;

  @ApiProperty({ enum: ImportKind, enumName: "ImportKind", description: "Loại kho", example: "NOISE" })
  kind!: ImportKind;

  @ApiProperty({ description: "Nguồn của kho", example: "https://zenodo.org/records/1227121" })
  source!: string;

  @ApiPropertyOptional({ nullable: true, description: "Với FETCH: bộ trên Hugging Face hay URL của zip", example: "doof-ferb/vlsp2020_vinai_100h" })
  fetchFrom!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Với FETCH: commit ghim hay sha256 của zip", example: null })
  fetchPin!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Với FETCH từ Hugging Face: mẫu đường các tệp tải; null là mọi tệp", example: "data/train-*" })
  fetchInclude!: string | null;

  @ApiProperty({ description: "Giấy phép của kho", example: "CC BY 4.0" })
  license!: string;

  @ApiProperty({ enum: ImportWay, enumName: "ImportWay", description: "Cách đưa kho lên", example: "UPLOAD" })
  way!: ImportWay;

  @ApiProperty({ enum: IMPORT_STATES, description: "UPLOADING: chờ zip; UNQUEUED: kho sẵn mà job chưa xếp được; còn lại là trạng thái job", example: "DONE" })
  state!: ImportState;

  @ApiPropertyOptional({ nullable: true, description: "Cỡ zip đã nhận, byte", example: 52_428_800 })
  sizeBytes!: number | null;

  @ApiPropertyOptional({ nullable: true, description: "sha256 của zip đã nhận", example: null })
  sha256!: string | null;

  @ApiPropertyOptional({ nullable: true, format: "uuid", description: "Job sàng lọc gần nhất", example: ID_EXAMPLE })
  jobId!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Số mẩu đã sàng; trống tới khi đọc bảng sàng lọc", example: 120 })
  clips!: number | null;

  @ApiPropertyOptional({ nullable: true, description: "Số mẩu giữ", example: 112 })
  kept!: number | null;

  @ApiPropertyOptional({
    nullable: true,
    type: "object",
    additionalProperties: { type: "number" },
    description: "Số mẩu bị loại theo lý do",
    example: { silent: 5, duplicate: 3 },
  })
  reasons!: Record<string, number> | null;

  @ApiPropertyOptional({ nullable: true, description: "Người tạo; trống khi tài khoản đã xoá", example: "Quản trị" })
  createdBy!: string | null;

  @ApiProperty({ format: "date-time", description: "Lúc tạo, giờ UTC", example: "2026-12-05T13:20:00.000Z" })
  createdAt!: string;
}

export class ImportDetailView extends ImportView {
  @ApiProperty({ type: [ImportRejectView], description: "Các mẩu bị loại đầu tiên, tối đa 200" })
  firstRejects!: ImportRejectView[];
}

export class ImportPageView {
  @ApiProperty({ type: [ImportView], description: "Các lần nhập của trang, mới trước" })
  rows!: ImportView[];

  @ApiProperty({ description: "Số lần nhập khớp bộ lọc", example: 3 })
  total!: number;
}

export class ImportCountsView {
  @ApiProperty({ description: "Mọi lần nhập", example: 3 })
  all!: number;

  @ApiProperty({ type: "object", additionalProperties: { type: "number" }, description: "Số lần nhập theo loại", example: { SPEECH: 1, NOISE: 2, RIR: 0 } })
  byKind!: Record<ImportKind, number>;

  @ApiProperty({ type: "object", additionalProperties: { type: "number" }, description: "Số lần nhập theo trạng thái", example: { DONE: 2, UPLOADING: 1 } })
  byState!: Record<string, number>;
}

export class SampleLayoutParam {
  @ApiProperty({
    enum: SAMPLE_LAYOUTS,
    description: "Dạng của zip mẫu: tsv là metadata.tsv ở gốc, hf là thư mục âm thanh của Hugging Face, pairs là cặp .wav và .txt cùng tên như VLSP",
    example: "hf",
  })
  @IsIn(SAMPLE_LAYOUTS)
  layout!: SampleLayout;
}
