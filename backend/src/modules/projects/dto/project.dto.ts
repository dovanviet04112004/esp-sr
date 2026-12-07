import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateIf } from "class-validator";

import { BOARD, CHIPS, DeviceCommandSetView } from "../../devices/dto/device.dto.js";

const NAME_MAX = 64;
const NOTE_MAX = 500;
const PROJECT_EXAMPLE = "7a1c3e5f-9b2d-4f6a-8c0e-2d4f6a8c0e1b";

export class ProjectView {
  @ApiProperty({ format: "uuid", description: "Mã dự án", example: PROJECT_EXAMPLE })
  id!: string;

  @ApiProperty({ description: "Khoá firmware báo trong up/status (APP_PROJECT_KEY)", example: "journal" })
  key!: string;

  @ApiProperty({ description: "Tên dự án; dự án api tự tạo mang tên bằng khoá cho tới khi quản trị đặt lại", example: "Ghi nhật ký" })
  name!: string;

  @ApiPropertyOptional({ nullable: true, description: "Mô tả ngắn", example: "Board camera ghi nhật ký đồng ruộng" })
  description!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Loại board của dự án, như B hay C", example: "C" })
  board!: string | null;

  @ApiPropertyOptional({ enum: CHIPS, nullable: true, description: "Chip của board trong dự án", example: "esp32s3" })
  chip!: string | null;

  @ApiPropertyOptional({ type: DeviceCommandSetView, nullable: true, description: "Bộ lệnh mặc định gửi cho board vừa được nhận" })
  commandSet!: DeviceCommandSetView | null;

  @ApiPropertyOptional({ nullable: true, minimum: 0, maximum: 100, description: "Âm lượng mặc định, phần trăm", example: 70 })
  volumePercent!: number | null;

  @ApiProperty({ description: "Số board của dự án, kể cả board chờ nhận", example: 42 })
  boards!: number;

  @ApiProperty({ description: "Board đã nhận đang online", example: 37 })
  online!: number;

  @ApiProperty({ description: "Board chờ nhận đã báo dự án này", example: 3 })
  pending!: number;

  @ApiProperty({ description: "Board đã nhận chưa chạy bản mới nhất của chip và board của nó", example: 5 })
  update!: number;
}

export class UpdateProjectDto {
  @ApiPropertyOptional({ minLength: 1, maxLength: NAME_MAX, description: "Tên mới", example: "Ghi nhật ký" })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(NAME_MAX)
  name?: string;

  @ApiPropertyOptional({ maxLength: NOTE_MAX, nullable: true, description: "Mô tả mới; null bỏ mô tả", example: "Board camera ghi nhật ký đồng ruộng" })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(NOTE_MAX)
  description?: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Loại board; null bỏ", example: "C" })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Matches(BOARD)
  board?: string | null;

  @ApiPropertyOptional({ enum: CHIPS, nullable: true, description: "Chip; null bỏ", example: "esp32s3" })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsIn(CHIPS)
  chip?: string | null;

  @ApiPropertyOptional({ format: "uuid", nullable: true, description: "Bộ lệnh mặc định; null bỏ", example: "0b8f1c3e-7d2a-4f6b-9a1e-3c5d7e9f1a2b" })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsUUID()
  commandSetId?: string | null;

  @ApiPropertyOptional({ nullable: true, minimum: 0, maximum: 100, description: "Âm lượng mặc định, phần trăm; null bỏ", example: 70 })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(0)
  @Max(100)
  volumePercent?: number | null;
}

export class ProjectAppliedView {
  @ApiProperty({ type: [String], description: "Board đã nhận bộ lệnh mặc định; board offline nhận khi nối lại vì bộ lệnh đi retained", example: ["sr-30eda01e4630"] })
  commands!: string[];

  @ApiProperty({ type: [String], description: "Board đã nhận âm lượng mặc định", example: ["sr-30eda01e4630"] })
  volume!: string[];

  @ApiProperty({ type: [String], description: "Board offline không nhận được âm lượng: down/cmd không giữ lại để gửi sau", example: [] })
  offline!: string[];
}
