import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from "class-validator";

export const AUDIT_PAGE_MAX = 100;

export class AuditQueryDto {
  @ApiPropertyOptional({ format: "uuid", description: "Chỉ các dòng của người này", example: "5f0c2a7e-1d2b-4c3a-9e8f-1a2b3c4d5e6f" })
  @IsOptional()
  @IsUUID()
  actorId?: string;

  @ApiPropertyOptional({ description: "Chỉ các dòng về loại thứ này", example: "user" })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  subjectType?: string;

  @ApiPropertyOptional({ description: "Chỉ các dòng về đúng thứ này, cùng với subjectType", example: "5f0c2a7e-1d2b-4c3a-9e8f-1a2b3c4d5e6f" })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  subjectId?: string;

  @ApiPropertyOptional({ description: "Trang sau: next của trang trước; bỏ trống là trang mới nhất", example: "1024" })
  @IsOptional()
  @Matches(/^\d{1,19}$/)
  before?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: AUDIT_PAGE_MAX, default: 50, description: "Số dòng mỗi trang", example: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(AUDIT_PAGE_MAX)
  limit?: number;
}

export class AuditActorView {
  @ApiProperty({ format: "uuid", description: "Mã tài khoản đã làm", example: "5f0c2a7e-1d2b-4c3a-9e8f-1a2b3c4d5e6f" })
  id!: string;

  @ApiProperty({ description: "Email của tài khoản ấy", example: "admin@example.com" })
  email!: string;

  @ApiProperty({ description: "Tên hiển thị của tài khoản ấy", example: "Quản trị" })
  name!: string;
}

export class AuditView {
  @ApiProperty({ description: "Số thứ tự của dòng, tăng dần theo thời gian", example: "1024" })
  id!: string;

  @ApiProperty({ format: "date-time", description: "Lúc ghi, giờ UTC", example: "2026-12-03T09:15:42.120Z" })
  ts!: string;

  @ApiProperty({ description: "Việc đã làm", example: "user.update" })
  action!: string;

  @ApiProperty({ description: "Loại thứ bị tác động", example: "user" })
  subjectType!: string;

  @ApiProperty({ description: "Mã của thứ bị tác động", example: "5f0c2a7e-1d2b-4c3a-9e8f-1a2b3c4d5e6f" })
  subjectId!: string;

  @ApiPropertyOptional({
    type: "object",
    additionalProperties: true,
    nullable: true,
    description: "Chi tiết: với một lần sửa là giá trị trước và sau của từng trường đã đổi",
    example: { role: { from: "USER", to: "ENGINEER" } },
  })
  meta!: object | null;

  @ApiPropertyOptional({ type: AuditActorView, nullable: true, description: "Người đã làm; trống khi là hệ thống hay tài khoản đã xoá" })
  actor!: AuditActorView | null;
}

export class AuditPageView {
  @ApiProperty({ type: [AuditView], description: "Các dòng, mới nhất trước" })
  items!: AuditView[];

  @ApiPropertyOptional({ nullable: true, description: "Giá trị before cho trang sau; trống khi đã hết", example: "974" })
  next!: string | null;
}
