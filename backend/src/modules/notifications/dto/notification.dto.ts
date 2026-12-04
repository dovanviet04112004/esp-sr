import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { NoticeKind, NoticeLevel, RuleTrigger } from "@prisma/client";
import { IsIn, IsOptional } from "class-validator";

import { OffsetPageDto } from "../../../common/dto/pagination.dto.js";

const ID_EXAMPLE = "3e1f5a7c-9b2d-4f6e-8a0c-2d4f6b8a0c1e";
export const NOTICE_TABS = ["todo", "unread", "all"] as const;
export type NoticeTab = (typeof NOTICE_TABS)[number];

export class ListNotificationsDto extends OffsetPageDto {
  @ApiPropertyOptional({ enum: NOTICE_TABS, description: "todo: việc cần làm chưa xong; unread: chưa đọc; all hay trống: mọi thông báo", example: "unread" })
  @IsOptional()
  @IsIn(NOTICE_TABS)
  tab?: NoticeTab;
}

export class NoticeRuleView {
  @ApiProperty({ format: "uuid", description: "Mã luật", example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ description: "Tên luật", example: "Board kho mất kết nối" })
  name!: string;

  @ApiProperty({ enum: RuleTrigger, enumName: "RuleTrigger", description: "Loại kích hoạt của luật", example: "DEVICE_OFFLINE" })
  trigger!: RuleTrigger;
}

export class NoticeDeviceView {
  @ApiProperty({ description: "Mã board", example: "sr-30eda01e4630" })
  deviceId!: string;

  @ApiPropertyOptional({ nullable: true, description: "Tên board", example: "Kho phía sau" })
  name!: string | null;
}

export class NotificationView {
  @ApiProperty({ format: "uuid", description: "Mã thông báo", example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ enum: NoticeKind, enumName: "NoticeKind", description: "Loại thông báo: RULE là một luật nhắc vừa bắn", example: "RULE" })
  kind!: NoticeKind;

  @ApiProperty({ enum: NoticeLevel, enumName: "NoticeLevel", description: "INFO: để biết; TODO: việc cần làm, nằm ở tab Cần làm tới khi xong", example: "INFO" })
  level!: NoticeLevel;

  @ApiPropertyOptional({ type: NoticeRuleView, nullable: true, description: "Luật đã bắn; null khi luật đã bị xoá" })
  rule!: NoticeRuleView | null;

  @ApiPropertyOptional({ type: NoticeDeviceView, nullable: true, description: "Board của thông báo; null khi luật không có board" })
  device!: NoticeDeviceView | null;

  @ApiProperty({ type: "object", additionalProperties: true, description: "Các số đã làm luật bắn, để web dựng chữ", example: { minutes: 10 } })
  detail!: Record<string, unknown>;

  @ApiPropertyOptional({ format: "date-time", nullable: true, description: "Lúc đọc; null khi chưa đọc", example: null })
  readAt!: string | null;

  @ApiPropertyOptional({ format: "date-time", nullable: true, description: "Lúc bấm Xong việc cần làm", example: null })
  doneAt!: string | null;

  @ApiProperty({ format: "date-time", description: "Lúc tạo, giờ UTC", example: "2026-12-05T08:00:00.000Z" })
  createdAt!: string;
}

export class NotificationPageView {
  @ApiProperty({ type: [NotificationView], description: "Các thông báo của trang, mới trước" })
  rows!: NotificationView[];

  @ApiProperty({ description: "Số thông báo khớp tab", example: 12 })
  total!: number;
}

export class NotificationCountsView {
  @ApiProperty({ description: "Số thông báo chưa đọc", example: 3 })
  unread!: number;

  @ApiProperty({ description: "Số việc cần làm chưa xong", example: 1 })
  todo!: number;
}
