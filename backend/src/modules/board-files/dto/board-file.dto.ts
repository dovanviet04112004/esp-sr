import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsIn, IsInt, IsOptional, Matches, Max, Min } from "class-validator";

import { CursorPageDto } from "../../../common/dto/pagination.dto.js";
import { NAV_LOG_MAX_S } from "../../../common/generated/sensing.js";

export const BOARD_FILE_KINDS = ["NAV", "TRACK"] as const;
export type BoardFileKindName = (typeof BOARD_FILE_KINDS)[number];
const MINUTES_MAX = NAV_LOG_MAX_S / 60;

export class BoardFilesQueryDto extends CursorPageDto {
  @ApiPropertyOptional({ enum: BOARD_FILE_KINDS, description: "Chỉ một loại file: NAV là nhật ký thô IMU và GPS, TRACK là vết đi", example: "NAV" })
  @IsOptional()
  @IsIn(BOARD_FILE_KINDS)
  kind?: BoardFileKindName;
}

export class BoardFileView {
  @ApiProperty({ description: "Mã file", example: "5b1f2c3d-4e5f-4a6b-8c9d-0e1f2a3b4c5d" })
  id!: string;

  @ApiProperty({ enum: BOARD_FILE_KINDS, description: "Loại file", example: "NAV" })
  kind!: BoardFileKindName;

  @ApiProperty({ description: "Lượt chạy của board khi ghi file", example: 343 })
  boot!: number;

  @ApiProperty({ description: "Số thứ tự file trong lượt chạy ấy", example: 1 })
  fileSeq!: number;

  @ApiProperty({ description: "Cỡ file, byte", example: 1204224 })
  bytes!: number;

  @ApiProperty({ description: "Giờ server nhận đủ file, ISO 8601", example: "2026-12-09T03:40:55.956Z" })
  receivedAt!: string;

  @ApiProperty({ description: "Đường tải file, ký có hạn, không cần token", example: "/api/board-files/5b1f2c3d-4e5f-4a6b-8c9d-0e1f2a3b4c5d/content?exp=1796360400&sig=Qm9hcmQgQw" })
  link!: string;
}

export class BoardFilesPageView {
  @ApiProperty({ type: [BoardFileView], description: "File của trang này, mới nhất trước" })
  rows!: BoardFileView[];

  @ApiProperty({ description: "Tổng số file khớp bộ lọc", example: 6 })
  total!: number;

  @ApiProperty({ description: "Tổng là số đếm đủ, không phải mức trần", example: true })
  totalIsExact!: boolean;

  @ApiPropertyOptional({ description: "Con trỏ trang sau; vắng khi hết", example: "MjAyNi0xMi0wOVQwMzo0MDo1NS45NTZafDViMWY" })
  next?: string;
}

export class BoardFileMediaDto {
  @ApiProperty({ description: "Hạn của đường, giờ Unix tính bằng giây", example: 1796360400 })
  @Matches(/^\d{1,12}$/)
  exp!: string;

  @ApiProperty({ description: "Chữ ký HMAC của đường và hạn, base64url", example: "Qm9hcmQgQw" })
  @Matches(/^[A-Za-z0-9_-]{1,64}$/)
  sig!: string;
}

export class NavLogDto {
  @ApiProperty({
    minimum: 0,
    maximum: MINUTES_MAX,
    description: "Ghi nhật ký thô bao nhiêu phút; 0 dừng ngay lần đang ghi",
    example: 30,
  })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MINUTES_MAX)
  minutes!: number;
}
