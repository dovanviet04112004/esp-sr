import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { NoticeChannel, NoticeItemState, NoticeKind, NoticeLevel, NoticeOutcome, NoticeSubject } from "@prisma/client";
import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsEnum, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength } from "class-validator";

import { BATCH_MAX } from "../../../common/dto/batch.dto.js";
import { CursorPageDto } from "../../../common/dto/pagination.dto.js";
import { NOTICE_CATEGORIES, type NoticeCategory } from "../notice-kinds.js";

const ID_EXAMPLE = "3e1f5a7c-9b2d-4f6e-8a0c-2d4f6b8a0c1e";
const DEVICE_ID = /^[A-Za-z0-9_-]{4,32}$/;
const SEARCH_MAX = 100;

export const NOTICE_STATUSES = ["action", "unread", "all", "archived"] as const;
export type NoticeStatus = (typeof NOTICE_STATUSES)[number];
export const MARK_ACTIONS = ["read", "unread", "archive", "unarchive"] as const;
export type MarkAction = (typeof MARK_ACTIONS)[number];
/** The languages a lock screen speaks, as the web's two catalogues. */
export const PUSH_LOCALES = ["vi", "en"] as const;
export type PushLocale = (typeof PUSH_LOCALES)[number];

/** What a list narrows by; every field narrows, none widens. */
export interface NoticeFilter {
  status?: NoticeStatus;
  category?: NoticeCategory;
  search?: string;
}

export class NoticeFilterDto implements NoticeFilter {
  @ApiPropertyOptional({
    enum: NOTICE_STATUSES,
    description: "action: việc đang mở mình nằm trong nhóm; unread: chưa đọc; all hay trống: mọi dòng chưa cất; archived: đã cất",
    example: "unread",
  })
  @IsOptional()
  @IsIn(NOTICE_STATUSES)
  status?: NoticeStatus;

  @ApiPropertyOptional({ enum: NOTICE_CATEGORIES, description: "Nhóm của loại thông báo: board, thu mẫu, huấn luyện, hệ thống", example: "BOARDS" })
  @IsOptional()
  @IsIn(NOTICE_CATEGORIES)
  category?: NoticeCategory;

  @ApiPropertyOptional({ maxLength: SEARCH_MAX, description: "Tìm theo tên hay mã board, gập dấu", example: "kho" })
  @IsOptional()
  @IsString()
  @MaxLength(SEARCH_MAX)
  search?: string;
}

export class ListNotificationsDto extends CursorPageDto {
  @ApiPropertyOptional({ enum: NOTICE_STATUSES, description: "action: việc đang mở; unread: chưa đọc; all hay trống: mọi dòng chưa cất; archived: đã cất", example: "action" })
  @IsOptional()
  @IsIn(NOTICE_STATUSES)
  status?: NoticeStatus;

  @ApiPropertyOptional({ enum: NOTICE_CATEGORIES, description: "Nhóm của loại thông báo", example: "RECORDING" })
  @IsOptional()
  @IsIn(NOTICE_CATEGORIES)
  category?: NoticeCategory;

  @ApiPropertyOptional({ maxLength: SEARCH_MAX, description: "Tìm theo tên hay mã board, gập dấu", example: "sr-30eda01e4630" })
  @IsOptional()
  @IsString()
  @MaxLength(SEARCH_MAX)
  search?: string;
}

export class MarkNotificationsDto extends NoticeFilterDto {
  @ApiPropertyOptional({ type: [String], description: `Mã các dòng của chính mình, 1 tới ${BATCH_MAX}`, example: [ID_EXAMPLE] })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BATCH_MAX)
  @ArrayUnique()
  @IsUUID("all", { each: true })
  ids?: string[];

  @ApiPropertyOptional({ description: "true: mọi dòng khớp bộ lọc gửi kèm (status, category, search)", example: true })
  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  all?: boolean;

  @ApiPropertyOptional({ description: "Mọi dòng về một board; trang của board gửi lúc mở", example: "sr-30eda01e4630" })
  @IsOptional()
  @IsString()
  @Matches(DEVICE_ID)
  deviceId?: string;
}

export class SetPreferenceDto {
  @ApiProperty({ enum: NoticeKind, enumName: "NoticeKind", description: "Loại thông báo", example: "BOARD_UPDATE" })
  @IsEnum(NoticeKind)
  kind!: NoticeKind;

  @ApiProperty({ enum: NoticeChannel, enumName: "NoticeChannel", description: "Kênh: IN_APP là chuông và trang Thông báo, PUSH là đẩy tới máy", example: "PUSH" })
  @IsEnum(NoticeChannel)
  channel!: NoticeChannel;

  @ApiProperty({ description: "true nhận, false thôi nhận (tắt trong web thì dòng vẫn ghi, ở dạng đã cất)", example: false })
  @Type(() => Boolean)
  @IsBoolean()
  on!: boolean;
}

export class NoticeActorView {
  @ApiProperty({ format: "uuid", description: "Mã tài khoản đã xử lý", example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ description: "Tên người đã xử lý", example: "Trần Bình" })
  name!: string;
}

export class NoticeItemView {
  @ApiProperty({ description: "Khoá của việc, chung cho mọi người nhận", example: "board-offline:sr-30eda01e4630" })
  key!: string;

  @ApiProperty({ enum: NoticeItemState, enumName: "NoticeItemState", description: "OPEN đang chờ; DONE đã xong; CLEARED tình trạng tự hết; EXPIRED hết nghĩa", example: "OPEN" })
  state!: NoticeItemState;

  @ApiPropertyOptional({ enum: NoticeOutcome, enumName: "NoticeOutcome", nullable: true, description: "Việc đã xong thế nào: COMPLETED, ACCEPTED (đã nhận vào sổ), RESOLVED (đóng tay)", example: null })
  outcome!: NoticeOutcome | null;

  @ApiPropertyOptional({ type: NoticeActorView, nullable: true, description: "Người đã xử lý; null khi hệ tự đóng" })
  actor!: NoticeActorView | null;

  @ApiProperty({ format: "date-time", description: "Lúc việc mở, giờ UTC", example: "2026-12-07T01:00:00.000Z" })
  openedAt!: string;

  @ApiPropertyOptional({ format: "date-time", nullable: true, description: "Lúc việc đóng; null khi còn mở", example: null })
  closedAt!: string | null;

  @ApiProperty({ description: "Người đọc bấm Xong được không: loại đóng tay được, việc còn mở và họ còn trong nhóm", example: true })
  resolvable!: boolean;
}

export class NoticeSubjectView {
  @ApiProperty({ enum: NoticeSubject, enumName: "NoticeSubject", description: "Loại chủ thể: board, việc thu, hàng chờ, job, lượt học, tài khoản, phép kiểm", example: "DEVICE" })
  type!: NoticeSubject;

  @ApiPropertyOptional({ nullable: true, description: "Mã chủ thể; null khi người đọc không còn thấy nó", example: "sr-30eda01e4630" })
  id!: string | null;

  @ApiProperty({ description: "true khi chủ thể ngoài phạm vi người đọc lúc này: không tên, không đường mở", example: false })
  hidden!: boolean;

  @ApiPropertyOptional({ nullable: true, description: "Tên đọc lúc này: tên board (hay mã khi chưa đặt), lệnh của job, tên chuỗi, tên tài khoản", example: "Kho phía sau" })
  name!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Mã board mà thông báo nói về, khi người đọc thấy nó", example: "sr-30eda01e4630" })
  deviceId!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Tên chủ board, chỉ quản trị thấy", example: "Nguyễn An" })
  ownerName!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Tên đăng nhập của tài khoản bị khoá, chỉ ADMIN thấy", example: "0901234567" })
  login!: string | null;
}

export class NoticeRowView {
  @ApiProperty({ format: "uuid", description: "Mã dòng thông báo", example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ enum: NoticeKind, enumName: "NoticeKind", description: "Loại thông báo (KẾ HOẠCH §10.11)", example: "BOARD_OFFLINE" })
  kind!: NoticeKind;

  @ApiProperty({ enum: NOTICE_CATEGORIES, description: "Nhóm của loại, đọc từ bảng tra", example: "BOARDS" })
  category!: NoticeCategory;

  @ApiProperty({ enum: NoticeLevel, enumName: "NoticeLevel", description: "Mức: INFO, ACTION, WARNING, CRITICAL", example: "WARNING" })
  level!: NoticeLevel;

  @ApiProperty({ type: "object", additionalProperties: true, description: "Mã và số loại ấy mang, để web dựng câu", example: { since: "2026-12-07T01:00:00.000Z" } })
  facts!: Record<string, unknown>;

  @ApiPropertyOptional({ format: "date-time", nullable: true, description: "Lúc đọc; null khi chưa đọc", example: null })
  readAt!: string | null;

  @ApiPropertyOptional({ format: "date-time", nullable: true, description: "Lúc cất; null khi chưa cất", example: null })
  archivedAt!: string | null;

  @ApiPropertyOptional({ format: "date-time", nullable: true, description: "Lúc rời nhóm của việc (đổi vai, board trao tay)", example: null })
  leftAt!: string | null;

  @ApiProperty({ format: "date-time", description: "Lúc dòng nổi lên gần nhất: lúc ghi, hay lúc ghi lại với số khác", example: "2026-12-07T01:00:00.000Z" })
  raisedAt!: string;

  @ApiProperty({ format: "date-time", description: "Lúc ghi lần đầu, giờ UTC", example: "2026-12-07T01:00:00.000Z" })
  createdAt!: string;

  @ApiProperty({ description: "Số lần dòng nổi lại", example: 0 })
  remindCount!: number;

  @ApiPropertyOptional({ type: NoticeItemView, nullable: true, description: "Việc của dòng; null khi là tin" })
  item!: NoticeItemView | null;

  @ApiPropertyOptional({ type: NoticeSubjectView, nullable: true, description: "Chủ thể dựng lúc đọc qua phạm vi người đọc" })
  subject!: NoticeSubjectView | null;
}

export class NoticePageView {
  @ApiProperty({ type: [NoticeRowView], description: "Các dòng của trang, mới nổi lên trước" })
  rows!: NoticeRowView[];

  @ApiProperty({ description: "Số dòng khớp bộ lọc, dừng ở trần đếm", example: 12 })
  total!: number;

  @ApiProperty({ description: "false khi đếm dừng ở trần, tổng thật lớn hơn", example: true })
  totalIsExact!: boolean;

  @ApiPropertyOptional({ nullable: true, description: "Con trỏ của trang kế; null khi hết", example: null })
  next!: string | null;
}

export class NoticeCountsView {
  @ApiProperty({ description: "Số dòng chưa đọc, chưa cất, chưa rời nhóm: số trên chuông", example: 3 })
  unread!: number;

  @ApiProperty({ description: "Số việc đang mở mình nằm trong nhóm: số của tab Cần làm", example: 1 })
  action!: number;

  @ApiProperty({ description: "Số việc mức CRITICAL đang mở: chuông đỏ khi lớn hơn 0", example: 0 })
  critical!: number;
}

export class MarkedView extends NoticeCountsView {
  @ApiProperty({ description: "Số dòng vừa đổi", example: 2 })
  changed!: number;
}

export class PreferenceView {
  @ApiProperty({ enum: NoticeKind, enumName: "NoticeKind", description: "Loại thông báo vai này nhận", example: "BOARD_UPDATE" })
  kind!: NoticeKind;

  @ApiProperty({ enum: NOTICE_CATEGORIES, description: "Nhóm của loại, để Cài đặt chia nhóm", example: "BOARDS" })
  category!: NoticeCategory;

  @ApiProperty({ enum: NoticeChannel, enumName: "NoticeChannel", description: "Kênh: IN_APP là chuông và trang Thông báo, PUSH là đẩy tới máy", example: "IN_APP" })
  channel!: NoticeChannel;

  @ApiProperty({ description: "Đang nhận hay không; mặc định bật", example: true })
  on!: boolean;

  @ApiProperty({ description: "false ở ô trong web của một việc, ô ấy khoá bật; ô đẩy luôn tắt được", example: true })
  mutable!: boolean;
}

const ENDPOINT_MAX = 512;
const KEY_MAX = 256;
const AGENT_MAX = 200;
const BASE64URL = /^[A-Za-z0-9_-]+=*$/;
const ENDPOINT_EXAMPLE = "https://fcm.googleapis.com/fcm/send/dXJsOmV4YW1wbGU6c3Vic2NyaXB0aW9u";
const DEVICE_EXAMPLE = "4bb7fb6b-6b0f-42af-9b7a-2f2a5c7a23f7";

export class SubscribeDto {
  @ApiProperty({ maxLength: ENDPOINT_MAX, description: "Địa chỉ dịch vụ đẩy trình duyệt cấp cho máy này; nó là khoá của máy", example: ENDPOINT_EXAMPLE })
  @IsString()
  @MaxLength(ENDPOINT_MAX)
  endpoint!: string;

  @ApiProperty({
    maxLength: KEY_MAX,
    description: "Khoá công khai P-256 của đăng ký, base64url, đúng như trình duyệt đưa",
    example: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM",
  })
  @IsString()
  @Matches(BASE64URL)
  @MaxLength(KEY_MAX)
  p256dh!: string;

  @ApiProperty({ maxLength: KEY_MAX, description: "Khoá bí mật xác thực của đăng ký, base64url", example: "tBHItJI5svbpez7KI4CCXg" })
  @IsString()
  @Matches(BASE64URL)
  @MaxLength(KEY_MAX)
  auth!: string;

  @ApiPropertyOptional({
    maxLength: AGENT_MAX,
    description: "Trình duyệt đã đăng ký, để người dùng phân biệt các máy của mình",
    example: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
  })
  @IsOptional()
  @IsString()
  @MaxLength(AGENT_MAX)
  userAgent?: string;

  @ApiProperty({ enum: PUSH_LOCALES, description: "Ngôn ngữ của trang đang bật đẩy; màn khoá nói bằng ngôn ngữ ấy", example: "vi" })
  @IsIn(PUSH_LOCALES)
  locale!: PushLocale;
}

export class UnsubscribeQueryDto {
  // Left to the service, so a missing one answers PUSH_ENDPOINT_REQUIRED rather than a list of fields.
  @ApiPropertyOptional({ maxLength: ENDPOINT_MAX, description: "Endpoint của trình duyệt này; chỉ máy ấy của chính người gọi bị gỡ", example: ENDPOINT_EXAMPLE })
  @IsOptional()
  @IsString()
  @MaxLength(ENDPOINT_MAX)
  endpoint?: string;
}

export class SubscriptionView {
  @ApiProperty({ format: "uuid", description: "Mã máy nhận đẩy", example: DEVICE_EXAMPLE })
  id!: string;

  @ApiProperty({ description: "Địa chỉ dịch vụ đẩy của máy; trình duyệt so nó với đăng ký của chính mình để biết máy nào là máy này", example: ENDPOINT_EXAMPLE })
  endpoint!: string;

  @ApiPropertyOptional({ nullable: true, description: "Trình duyệt đã đăng ký; null khi nó không nói", example: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)" })
  userAgent!: string | null;

  @ApiProperty({ enum: PUSH_LOCALES, description: "Ngôn ngữ màn khoá của máy ấy", example: "vi" })
  locale!: PushLocale;

  @ApiProperty({ format: "date-time", description: "Lúc bật đẩy trên máy ấy, giờ UTC", example: "2026-12-07T01:00:00.000Z" })
  createdAt!: string;

  @ApiPropertyOptional({ format: "date-time", nullable: true, description: "Lần gần nhất dịch vụ đẩy nhận một tin cho máy ấy; null khi chưa có", example: null })
  lastSentAt!: string | null;
}

export class PushKeyView {
  @ApiPropertyOptional({
    nullable: true,
    description: "Khoá công khai VAPID, base64url, trình duyệt đăng ký bằng nó; null khi máy chủ chưa có khoá, tức đẩy đang tắt",
    example: "BA1Hxzyi1RUM1b5wjxsn7nGxAszw2u61m164i3MrAIxHF6YK5h4SDYic-dRuU_RCPCfA5aq9ojSwk5Y2EmClBPsI",
  })
  publicKey!: string | null;
}

export class SweptView {
  @ApiProperty({ description: "Tên lượt vừa chạy", example: "sweep" })
  name!: string;
}

export const SWEEPS = ["sweep", "retain"] as const;

export class IdsOfRowsDto {
  @ApiProperty({ type: [String], description: `Mã các dòng của chính mình, 1 tới ${BATCH_MAX} một lô`, example: [ID_EXAMPLE] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BATCH_MAX)
  @ArrayUnique()
  @IsUUID("all", { each: true })
  ids!: string[];
}
