import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { ReleaseKind } from "@prisma/client";
import { IsEnum, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength } from "class-validator";

import { OffsetPageDto } from "../../../common/dto/pagination.dto.js";
import { BOARD, CHIPS } from "../../devices/dto/device.dto.js";
import { FIRMWARE_VERSION, type Chip } from "../release-image.js";

// ota_manifest's version field holds 32 characters.
const VERSION_MAX = 32;
const NOTE_MAX = 200;
const SEARCH_MAX = 64;
const COMMIT = /^[0-9a-f]{40}$/;

const KIND_DOC = {
  enum: ReleaseKind,
  enumName: "ReleaseKind",
  description: "FIRMWARE: ảnh app ESP-IDF cho khe ota_0; MODELS: ảnh model SRMD cho khe models_0; VISION: ảnh thị giác SRVI cho khe vision_0",
  example: "FIRMWARE",
} as const;
const SHA256_EXAMPLE = "98911f5fc38f6101c3e7a2b4d5f6a7b8c9d0e1f2a3b4c5d6e7f8091a2b3c4d5e";
const RELEASE_ID_EXAMPLE = "3c1e9f2a-5b7d-4e8f-a1b2-c3d4e5f6a7b8";
const CHAIN_ID_EXAMPLE = "7a1b2c3d-4e5f-4a6b-8c9d-0e1f2a3b4c5d";
const COMMIT_EXAMPLE = "a2c0b86c9f1e4d3b2a1908f7e6d5c4b3a2918070";
const RUN_EXAMPLE = "/repo/ml/artifacts/wake/runs/20261204_a2c0b86_1f2e3d";

export class PublishReleaseDto {
  @ApiProperty(KIND_DOC)
  @IsEnum(ReleaseKind)
  kind!: ReleaseKind;

  @ApiProperty({ enum: CHIPS, description: "Chip bản dành cho; ảnh firmware phải dựng cho đúng chip này", example: "esp32s3" })
  @IsIn(CHIPS)
  chip!: Chip;

  @ApiProperty({ description: "Loại board bản dành cho, như B hay C", example: "C" })
  @Matches(BOARD)
  board!: string;

  @ApiProperty({ description: "Commit git dựng ra tệp, đủ 40 chữ hex như git rev-parse HEAD in", example: COMMIT_EXAMPLE })
  @Matches(COMMIT)
  commit!: string;

  @ApiPropertyOptional({
    maxLength: VERSION_MAX,
    description: "Phiên bản máy khai, như PROJECT_VER make release đọc; có thì phải khớp phiên bản đọc từ tệp",
    example: "0.1.0",
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(VERSION_MAX)
  version?: string;

  @ApiPropertyOptional({
    description: "Chỉ với MODELS và VISION: bản firmware thấp nhất chạy được ảnh này, dạng MAJOR.MINOR.PATCH; board chạy bản cũ hơn không được mời",
    example: "0.1.0",
  })
  @IsOptional()
  @Matches(FIRMWARE_VERSION)
  minFwVersion?: string;

  @ApiPropertyOptional({ maxLength: NOTE_MAX, description: "Ghi chú: bản này đổi gì", example: "Sửa lỗi nối lại Wi-Fi" })
  @IsOptional()
  @IsString()
  @MaxLength(NOTE_MAX)
  note?: string;

  @ApiPropertyOptional({
    format: "uuid",
    description: "Lượt huấn luyện mà bước phát hành gửi tệp; lượt ấy phải ghim vào chính máy gửi",
    example: CHAIN_ID_EXAMPLE,
  })
  @IsOptional()
  @IsUUID()
  chainId?: string;
}

export class ListReleasesDto extends OffsetPageDto {
  @ApiPropertyOptional({
    maxLength: SEARCH_MAX,
    description: "Tìm trong phiên bản, loại board, máy gửi, run, ghi chú (không phân biệt dấu), và đầu sha256 hay commit",
    example: "img-3662",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SEARCH_MAX)
  search?: string;

  @ApiPropertyOptional({ ...KIND_DOC, description: "Chỉ bản thuộc loại này" })
  @IsOptional()
  @IsEnum(ReleaseKind)
  kind?: ReleaseKind;

  @ApiPropertyOptional({ enum: CHIPS, description: "Chỉ bản dành cho chip này", example: "esp32s3" })
  @IsOptional()
  @IsIn(CHIPS)
  chip?: Chip;
}

export class ReleaseUploaderView {
  @ApiProperty({ format: "uuid", description: "Mã tài khoản đã tải tay", example: "5f0c2a7e-1d2b-4c3a-9e8f-1a2b3c4d5e6f" })
  id!: string;

  @ApiProperty({ description: "Tên người đã tải tay", example: "Kỹ sư Một" })
  name!: string;
}

export class ReleaseChainView {
  @ApiProperty({ format: "uuid", description: "Mã lượt huấn luyện", example: CHAIN_ID_EXAMPLE })
  id!: string;

  @ApiProperty({ description: "Tên chuỗi trong danh mục, tức mô hình đã học", example: "wake" })
  chain!: string;
}

export class ReleaseRowView {
  @ApiProperty({ format: "uuid", description: "Mã bản phát hành", example: RELEASE_ID_EXAMPLE })
  id!: string;

  @ApiProperty({ description: "Số board đã nhận cùng chip và board đang chạy đúng bản này, theo báo cuối của chúng", example: 3 })
  running!: number;

  @ApiProperty(KIND_DOC)
  kind!: ReleaseKind;

  @ApiProperty({ enum: CHIPS, description: "Chip bản dành cho", example: "esp32s3" })
  chip!: string;

  @ApiProperty({ description: "Loại board bản dành cho", example: "C" })
  board!: string;

  @ApiProperty({ description: "Phiên bản: PROJECT_VER của firmware, img-<crc32 header> của ảnh model, vis-<crc32 header> của ảnh thị giác", example: "0.1.0" })
  version!: string;

  @ApiProperty({ description: "Cỡ tệp, tính bằng byte", example: 2560000 })
  sizeBytes!: number;

  @ApiProperty({ description: "sha256 của cả tệp, chữ hex thường", example: SHA256_EXAMPLE })
  sha256!: string;

  @ApiPropertyOptional({ nullable: true, description: "Với MODELS và VISION: bản firmware thấp nhất chạy được ảnh", example: "0.1.0" })
  minFwVersion!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Ghi chú máy gửi kèm", example: "Sửa lỗi nối lại Wi-Fi" })
  note!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Máy đã gửi bản, theo vé của nó; trống ở bản tải tay trước khi chỉ máy được gửi", example: "dev-pc" })
  machine!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Commit git dựng ra tệp", example: COMMIT_EXAMPLE })
  commit!: string | null;

  @ApiPropertyOptional({ type: ReleaseChainView, nullable: true, description: "Lượt huấn luyện có bước phát hành đã gửi bản; trống với make release hay make models-release" })
  chain!: ReleaseChainView | null;

  @ApiPropertyOptional({ nullable: true, description: "Run của lượt huấn luyện ấy lúc gửi, trên đĩa của máy gửi", example: RUN_EXAMPLE })
  run!: string | null;

  @ApiProperty({ format: "date-time", description: "Lúc api nhận bản, giờ UTC", example: "2026-12-04T09:15:42.120Z" })
  createdAt!: string;

  @ApiPropertyOptional({ type: ReleaseUploaderView, nullable: true, description: "Người đã tải tay, chỉ ở bản trước khi chỉ máy được gửi" })
  createdBy!: ReleaseUploaderView | null;
}

export class FirmwareContentsView {
  @ApiProperty({ description: "Tên dự án trong esp_app_desc_t", example: "esp_sr" })
  projectName!: string;

  @ApiProperty({ description: "Bản ESP-IDF đã dựng ảnh", example: "v6.0.2" })
  idfVersion!: string;

  @ApiProperty({ description: "Ngày giờ dựng ảnh, như ảnh tự ghi, theo giờ của máy dựng", example: "Dec 4 2026 14:10:17" })
  builtAt!: string;

  @ApiProperty({ description: "Ảnh có khối chữ ký Secure Boot V2 sau nó (KẾ HOẠCH §7.6)", example: true })
  signed!: boolean;
}

export class ModelEntryView {
  @ApiProperty({ description: "Tên mục trong header", example: "wake" })
  name!: string;

  @ApiProperty({ description: "Loại mục: ESPDL, NORM, UNITS, COHORT, FRONT hay WEIGHTS (storage_format.h)", example: "ESPDL" })
  kind!: string;

  @ApiProperty({ description: "Cỡ mục, tính bằng byte", example: 128864 })
  sizeBytes!: number;

  @ApiProperty({ description: "sha256 của mục như header ghi, đã kiểm khớp với dữ liệu", example: SHA256_EXAMPLE })
  sha256!: string;

  @ApiProperty({ description: "Mục đọc tại chỗ trong flash, không chép lên PSRAM", example: false })
  inFlash!: boolean;
}

export class ModelsContentsView {
  @ApiProperty({ description: "format_ver của header ảnh model", example: 12 })
  formatVer!: number;

  @ApiProperty({ description: "grid_hash: băm của contracts/grid.yaml mà các model học theo", example: "0x5a1c3e7f" })
  gridHash!: string;

  @ApiProperty({ type: [ModelEntryView], description: "Các mục của ảnh theo thứ tự trong header" })
  entries!: ModelEntryView[];
}

export class VisionContentsView {
  @ApiProperty({ description: "format_ver của header ảnh thị giác", example: 1 })
  formatVer!: number;

  @ApiProperty({ description: "Tên model ghi trong header, do lượt huấn luyện đặt", example: "yolo26n-coco-s512" })
  name!: string;

  @ApiProperty({ description: "Cạnh ảnh vào S của đầu vào S×S, điểm ảnh", example: 512 })
  inputSize!: number;

  @ApiProperty({ description: "Điểm thấp nhất một khung được giữ, phần nghìn", example: 250 })
  scorePermille!: number;

  @ApiProperty({ description: "Số khung giữ lại mỗi ảnh, điểm cao trước", example: 32 })
  topK!: number;

  @ApiProperty({ type: [String], description: "Tên các lớp theo thứ tự kênh của mạng", example: ["person", "bicycle"] })
  classes!: string[];
}

export class ReleaseContentsView {
  @ApiPropertyOptional({ type: FirmwareContentsView, nullable: true, description: "Với FIRMWARE: những gì ảnh app tự khai" })
  firmware!: FirmwareContentsView | null;

  @ApiPropertyOptional({ type: ModelsContentsView, nullable: true, description: "Với MODELS: header và các mục của ảnh model" })
  models!: ModelsContentsView | null;

  @ApiPropertyOptional({ type: VisionContentsView, nullable: true, description: "Với VISION: header của ảnh thị giác và tên các lớp" })
  vision?: VisionContentsView | null;
}

export class ReleaseView extends ReleaseRowView {
  @ApiProperty({ type: ReleaseContentsView, description: "Nội dung đọc từ header của tệp lúc nhận" })
  contents!: ReleaseContentsView;
}

export class ReleasePublishView {
  @ApiProperty({ type: ReleaseView, description: "Bản vừa ghi, hay bản đã giữ đúng tệp này cho đúng đích ấy" })
  release!: ReleaseView;

  @ApiProperty({ description: "true khi tệp đã là bản của đích (loại, chip, board) này từ trước: không ghi gì mới, chỉ nối lượt huấn luyện kèm theo", example: false })
  existing!: boolean;
}

export class ReleasePageView {
  @ApiProperty({ type: [ReleaseRowView], description: "Các bản của trang này, mới nhất trước" })
  rows!: ReleaseRowView[];

  @ApiProperty({ description: "Số bản khớp bộ lọc, dừng ở trần đếm", example: 12 })
  total!: number;

  @ApiProperty({ description: "false khi số đếm đã chạm trần", example: true })
  totalIsExact!: boolean;
}

export class ReleaseCountsView {
  @ApiProperty({ description: "Mọi bản phát hành", example: 12 })
  all!: number;

  @ApiProperty({ description: "Số bản firmware", example: 5 })
  FIRMWARE!: number;

  @ApiProperty({ description: "Số bản ảnh model", example: 7 })
  MODELS!: number;

  @ApiProperty({ description: "Số bản ảnh thị giác", example: 1 })
  VISION!: number;

  @ApiProperty({ description: "Số bản cho ESP32-S3", example: 10 })
  esp32s3!: number;

  @ApiProperty({ description: "Số bản cho ESP32-S31", example: 2 })
  esp32s31!: number;
}
