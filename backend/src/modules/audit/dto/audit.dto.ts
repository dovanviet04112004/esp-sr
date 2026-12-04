import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength } from "class-validator";

import { CursorPageDto } from "../../../common/dto/pagination.dto.js";
import { AUDIT_ACTIONS, AUDIT_SUBJECTS, type AuditAction, type AuditSubject } from "../audit-actions.js";

const SUBJECTS = Object.values(AUDIT_SUBJECTS);
const ACTIONS = Object.values(AUDIT_ACTIONS);
const ID_MAX = 128;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

export class AuditQueryDto extends CursorPageDto {
  @ApiPropertyOptional({ format: "uuid", description: "Chỉ các dòng của người này", example: "5f0c2a7e-1d2b-4c3a-9e8f-1a2b3c4d5e6f" })
  @IsOptional()
  @IsUUID()
  actorId?: string;

  @ApiPropertyOptional({ enum: SUBJECTS, enumName: "AuditSubject", description: "Chỉ các dòng về loại thứ này", example: "device" })
  @IsOptional()
  @IsIn(SUBJECTS)
  subjectType?: AuditSubject;

  @ApiPropertyOptional({ maxLength: ID_MAX, description: "Chỉ các dòng về đúng thứ mang mã này, như một mã board", example: "sr-30eda01e4630" })
  @IsOptional()
  @IsString()
  @MaxLength(ID_MAX)
  subjectId?: string;

  @ApiPropertyOptional({ enum: ACTIONS, enumName: "AuditAction", description: "Chỉ các dòng của việc này", example: "device.accept" })
  @IsOptional()
  @IsIn(ACTIONS)
  action?: AuditAction;

  @ApiPropertyOptional({ description: "Ngày đầu, theo múi giờ của hệ", example: "2026-12-01" })
  @IsOptional()
  @Matches(ISO_DAY)
  from?: string;

  @ApiPropertyOptional({ description: "Ngày cuối, tính cả ngày ấy, theo múi giờ của hệ", example: "2026-12-04" })
  @IsOptional()
  @Matches(ISO_DAY)
  to?: string;
}

export class AuditActorView {
  @ApiProperty({ format: "uuid", description: "Mã tài khoản đã làm", example: "5f0c2a7e-1d2b-4c3a-9e8f-1a2b3c4d5e6f" })
  id!: string;

  @ApiPropertyOptional({ nullable: true, description: "Email của tài khoản ấy, nếu có", example: "admin@example.com" })
  email!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Số điện thoại của tài khoản ấy, nếu có", example: "0912345678" })
  phone!: string | null;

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

  @ApiPropertyOptional({ nullable: true, description: "Tên của thứ ấy khi nó còn: email hay số điện thoại của tài khoản, tên của bộ lệnh", example: "kysu@example.com" })
  subjectName!: string | null;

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
  rows!: AuditView[];

  @ApiProperty({ description: "Số dòng khớp bộ lọc, dừng ở trần đếm", example: 240 })
  total!: number;

  @ApiProperty({ description: "false khi số đếm đã chạm trần", example: true })
  totalIsExact!: boolean;

  @ApiPropertyOptional({ nullable: true, description: "Giá trị cursor cho trang sau; trống khi đã hết", example: "eyJzb3J0VmFsdWUiOiIyMDI2In0" })
  next!: string | null;
}

export class AuditVocabularyView {
  @ApiProperty({ type: [String], description: "Mọi việc một dòng có thể mang, để dựng bộ lọc", example: ["device.accept", "user.update"] })
  actions!: string[];

  @ApiProperty({ type: [String], description: "Mọi loại thứ một dòng có thể nói về", example: ["device", "user"] })
  subjects!: string[];
}
