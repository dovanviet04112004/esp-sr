import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { DeviceStatus } from "@prisma/client";
import { Transform, Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from "class-validator";

import { OffsetPageDto } from "../../../common/dto/pagination.dto.js";
import { EMAIL_MAX } from "../../auth/dto/auth.dto.js";

// The deviceId pattern of contracts/schema/status.schema.json: the broker's username for that board.
export const DEVICE_ID = /^[A-Za-z0-9_-]{4,32}$/;
const NAME_MAX = 64;
// The chips a model image is built for, as SRPIPE_CHIP names them (KEHOACH 10.1).
export const CHIPS = ["esp32s3", "esp32s31"] as const;
export const BOARD = /^[A-Za-z0-9_-]{1,16}$/;

const CHIP_DOC = { enum: CHIPS, description: "Chip của board: esp32s3 hay esp32s31", example: "esp32s3" } as const;
const BOARD_DOC = { description: "Loại board, như B hay C", example: "C" } as const;
// A batch past this goes in more than one request.
export { BATCH_MAX } from "../../../common/dto/batch.dto.js";
import { BATCH_MAX } from "../../../common/dto/batch.dto.js";
// The states the list filters by; online and offline only mean something for a board in the registry.
export const SHOWS = ["online", "offline", "pending", "update"] as const;
export type Show = (typeof SHOWS)[number];
/** A board row's update label (KEHOACH 10.10): behind the newest, moving to it, or stopped by a failed attempt. */
export const BOARD_UPDATES = ["BEHIND", "UPDATING", "FAILED"] as const;
export type BoardUpdate = (typeof BOARD_UPDATES)[number];
const SEARCH_MAX = 64;

export class DeviceOwnerView {
  @ApiProperty({ format: "uuid", description: "Mã tài khoản chủ board", example: "5f0c2a7e-1d2b-4c3a-9e8f-1a2b3c4d5e6f" })
  id!: string;

  @ApiProperty({ description: "Tên của chủ board", example: "Nhà anh Ba" })
  name!: string;

  @ApiPropertyOptional({ nullable: true, description: "Email của chủ board, nếu có", example: "anhba@example.com" })
  email!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Số điện thoại của chủ, chỉ khi họ không có email (KẾ HOẠCH §10.14)", example: "0912345678" })
  phone!: string | null;
}

export class DeviceCommandSetView {
  @ApiProperty({ format: "uuid", description: "Mã bộ lệnh", example: "0b8f1c3e-7d2a-4f6b-9a1e-3c5d7e9f1a2b" })
  id!: string;

  @ApiProperty({ description: "Tên bộ lệnh", example: "Mặc định" })
  name!: string;
}

export class DeviceProjectView {
  @ApiProperty({ format: "uuid", description: "Mã dự án", example: "7a1c3e5f-9b2d-4f6a-8c0e-2d4f6a8c0e1b" })
  id!: string;

  @ApiProperty({ description: "Khoá dự án firmware báo trong up/status", example: "journal" })
  key!: string;

  @ApiProperty({ description: "Tên dự án", example: "Ghi nhật ký" })
  name!: string;
}

export class DeviceView {
  @ApiProperty({ description: "Mã board, cũng là tên đăng nhập broker của nó", example: "sr-30eda01e4630" })
  deviceId!: string;

  @ApiPropertyOptional({ nullable: true, description: "Tên dễ nhớ do người nhận board đặt", example: "Board C phòng khách" })
  name!: string | null;

  @ApiProperty({ enum: DeviceStatus, enumName: "DeviceStatus", description: "PENDING: chờ nhận; ACTIVE: đã nhận vào sổ", example: "ACTIVE" })
  status!: DeviceStatus;

  @ApiPropertyOptional({ ...CHIP_DOC, nullable: true })
  chip!: string | null;

  @ApiPropertyOptional({ ...BOARD_DOC, nullable: true })
  board!: string | null;

  @ApiProperty({ description: "Board đang nối broker hay không, theo up/status và LWT", example: true })
  online!: boolean;

  @ApiPropertyOptional({ format: "date-time", nullable: true, description: "Lần cuối nghe thấy board, giờ UTC", example: "2026-12-03T09:15:42.120Z" })
  lastSeenAt!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Bản firmware board báo", example: "1.4.2" })
  fwVersion!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Bản ảnh model board báo trong heartbeat", example: "img-3fa2c1d0" })
  modelsVersion!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Ảnh thị giác board có camera báo: vis-<crc32 header>", example: "vis-1a2b3c4d" })
  visionVersion!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Địa chỉ trang của chính board trên mạng nó nối, từ up/status (KẾ HOẠCH §10.7)", example: "192.168.1.23" })
  ip!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Mã PIN 6 số của trang board; null với loại board không có trang", example: "042817" })
  webPin!: string | null;

  @ApiProperty({ description: "Board đã nhận mã PIN đang dùng chưa; chưa thì api gửi khi board online", example: true })
  webPinSent!: boolean;

  @ApiPropertyOptional({ type: DeviceOwnerView, nullable: true, description: "Người dùng cuối sở hữu board, nếu có" })
  owner!: DeviceOwnerView | null;

  @ApiPropertyOptional({ type: "object", additionalProperties: true, nullable: true, description: "heartbeat mới nhất, đúng như board gửi" })
  heartbeat!: object | null;

  @ApiPropertyOptional({ type: "object", additionalProperties: true, nullable: true, description: "sensors mới nhất của board C, đúng như board gửi" })
  sensors!: object | null;

  @ApiPropertyOptional({
    type: "object",
    additionalProperties: true,
    nullable: true,
    description: "Danh sách người nói board giữ, đúng như up/speakers: version, check, mỗi người có dấu giọng chưa (KẾ HOẠCH §3.17)",
  })
  roster!: object | null;

  @ApiPropertyOptional({
    nullable: true,
    description:
      "Wi-Fi của board đúng như up/wifi: mạng đang nối và thông tin của nó, mạng đã nhớ, mạng nghe được, kết quả lệnh Wi-Fi từ xa gần nhất (KẾ HOẠCH §10.6)",
  })
  wifi!: object | null;

  @ApiPropertyOptional({ nullable: true, description: "Âm lượng board đang chạy, phần trăm, theo heartbeat mới nhất", example: 80 })
  volumePercent!: number | null;

  @ApiPropertyOptional({ type: DeviceCommandSetView, nullable: true, description: "Bộ lệnh đã gửi tới board, nếu có" })
  commandSet!: DeviceCommandSetView | null;

  @ApiPropertyOptional({ type: DeviceProjectView, nullable: true, description: "Dự án của board (KẾ HOẠCH §10.6); USER luôn nhận null" })
  project!: DeviceProjectView | null;

  @ApiPropertyOptional({ nullable: true, description: "version của bộ lệnh đã gửi: giờ Unix lúc gửi, tính bằng giây", example: 1796350000 })
  commandsVersion!: number | null;

  @ApiPropertyOptional({ format: "date-time", nullable: true, description: "Lúc gửi bộ lệnh, giờ UTC", example: "2026-12-04T09:15:42.120Z" })
  commandsSentAt!: string | null;

  @ApiProperty({ description: "Bộ đã sửa sau lần gửi, board chưa có bản mới", example: false })
  commandsBehind!: boolean;

  @ApiPropertyOptional({ nullable: true, description: "Mã board từ chối bộ lệnh, kèm mã lệnh nếu có", example: "COMMANDS_INVALID:mo_den" })
  commandsRefusal!: string | null;

  @ApiPropertyOptional({
    enum: BOARD_UPDATES,
    enumName: "BoardUpdate",
    nullable: true,
    description:
      "Nhãn cập nhật của board trong sổ: BEHIND chưa chạy bản mới nhất của chip và board của nó; UPDATING đang cập nhật; FAILED lần " +
      "cập nhật gần nhất lỗi hay bị quay về; trống khi board chạy mọi bản mới nhất, chưa có bản nào, hay board chờ nhận",
    example: "BEHIND",
  })
  update!: BoardUpdate | null;
}

export class DeviceEventView {
  @ApiProperty({ description: "Số thứ tự của dòng, tăng dần", example: "8812" })
  id!: string;

  @ApiProperty({ description: "Loại sự kiện board báo", example: "COMMAND" })
  kind!: string;

  @ApiProperty({ format: "date-time", description: "Lúc api nhận, giờ UTC", example: "2026-12-03T09:15:42.120Z" })
  receivedAt!: string;

  @ApiProperty({ type: "object", additionalProperties: true, description: "Sự kiện đúng như board gửi" })
  payload!: object;
}

export class DeviceDetailView extends DeviceView {
  @ApiPropertyOptional({ type: "object", additionalProperties: true, nullable: true, description: "Mẫu telemetry mới nhất: trạng thái và các mẫu 100 ms" })
  telemetry!: object | null;

  @ApiPropertyOptional({ format: "date-time", nullable: true, description: "Lúc nhận heartbeat mới nhất", example: "2026-12-03T09:15:42.120Z" })
  heartbeatAt!: string | null;

  @ApiPropertyOptional({ format: "date-time", nullable: true, description: "Lúc nhận sensors mới nhất", example: "2026-12-03T09:15:42.120Z" })
  sensorsAt!: string | null;

  @ApiPropertyOptional({ format: "date-time", nullable: true, description: "Lúc nhận danh sách người nói mới nhất", example: "2026-12-03T09:15:42.120Z" })
  rosterAt!: string | null;

  @ApiProperty({ type: [DeviceEventView], description: "Các sự kiện gần nhất, mới nhất trước" })
  events!: DeviceEventView[];
}

export class DeviceEntryDto {
  @ApiProperty({ description: "Mã board, như tên đăng nhập broker của nó", example: "sr-30eda01e4630" })
  @IsString()
  @Matches(DEVICE_ID)
  deviceId!: string;

  @ApiPropertyOptional({ maxLength: NAME_MAX, description: "Tên dễ nhớ", example: "Board C phòng khách" })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(NAME_MAX)
  name?: string;

  @ApiPropertyOptional({ maxLength: EMAIL_MAX, description: "Email hay số điện thoại của tài khoản USER sẽ sở hữu board", example: "0912 345 678" })
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(EMAIL_MAX)
  owner?: string;

  @ApiPropertyOptional(CHIP_DOC)
  @IsOptional()
  @IsIn(CHIPS)
  chip?: string;

  @ApiPropertyOptional(BOARD_DOC)
  @IsOptional()
  @Matches(BOARD)
  board?: string;
}

export class AddDevicesDto {
  @ApiProperty({ type: [DeviceEntryDto], description: "Một hay nhiều board để đưa vào sổ, ví dụ từ một file CSV" })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BATCH_MAX)
  @ValidateNested({ each: true })
  @Type(() => DeviceEntryDto)
  items!: DeviceEntryDto[];
}

export class RefusedEntryView {
  @ApiProperty({ description: "Mã board của dòng bị từ chối", example: "sr-30eda01e4630" })
  deviceId!: string;

  @ApiProperty({ description: "Vì sao: OWNER_NOT_FOUND khi email hay số điện thoại chưa là tài khoản USER đang mở, DUPLICATE khi mã lặp trong lô", example: "OWNER_NOT_FOUND" })
  code!: string;
}

export class AddDevicesView {
  @ApiProperty({ type: [String], description: "Mã các board đã vào sổ", example: ["sr-30eda01e4630"] })
  added!: string[];

  @ApiProperty({ type: [RefusedEntryView], description: "Các dòng không vào được, mỗi dòng kèm lý do" })
  refused!: RefusedEntryView[];
}

export class AcceptDevicesDto {
  @ApiProperty({ type: [String], description: "Mã các board ở mục chờ nhận sẽ nhận cùng lúc", example: ["sr-30eda01e4630"] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BATCH_MAX)
  @Matches(DEVICE_ID, { each: true })
  deviceIds!: string[];

  @ApiPropertyOptional({ format: "uuid", description: "Tài khoản USER sở hữu cả loạt, nếu có", example: "5f0c2a7e-1d2b-4c3a-9e8f-1a2b3c4d5e6f" })
  @IsOptional()
  @IsUUID()
  ownerId?: string;

  @ApiPropertyOptional(CHIP_DOC)
  @IsOptional()
  @IsIn(CHIPS)
  chip?: string;

  @ApiPropertyOptional(BOARD_DOC)
  @IsOptional()
  @Matches(BOARD)
  board?: string;

  @ApiPropertyOptional({
    format: "uuid",
    description: "Dự án cả loạt vào; không gửi thì mỗi board vào dự án nó báo trong up/status (KẾ HOẠCH §10.6)",
    example: "7a1c3e5f-9b2d-4f6a-8c0e-2d4f6a8c0e1b",
  })
  @IsOptional()
  @IsUUID()
  projectId?: string;
}

export class UpdateDeviceDto {
  @ApiPropertyOptional({ maxLength: NAME_MAX, nullable: true, description: "Tên dễ nhớ mới; null bỏ tên, board hiện bằng mã", example: "Board C phòng ngủ" })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(NAME_MAX)
  name?: string | null;

  @ApiPropertyOptional({ format: "uuid", nullable: true, description: "Chủ mới; null bỏ chủ", example: "5f0c2a7e-1d2b-4c3a-9e8f-1a2b3c4d5e6f" })
  @IsOptional()
  @IsUUID()
  ownerId?: string | null;

  @ApiPropertyOptional(CHIP_DOC)
  @IsOptional()
  @IsIn(CHIPS)
  chip?: string;

  @ApiPropertyOptional(BOARD_DOC)
  @IsOptional()
  @Matches(BOARD)
  board?: string;

  @ApiPropertyOptional({ format: "uuid", nullable: true, description: "Dự án mới; null bỏ dự án", example: "7a1c3e5f-9b2d-4f6a-8c0e-2d4f6a8c0e1b" })
  @IsOptional()
  @IsUUID()
  projectId?: string | null;
}

export class ListDevicesDto extends OffsetPageDto {
  @ApiPropertyOptional({
    maxLength: SEARCH_MAX,
    description: "Tìm trong mã board, tên, và tên, email hay số điện thoại của chủ; không phân biệt dấu và hoa thường",
    example: "phong khach",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SEARCH_MAX)
  search?: string;

  @ApiPropertyOptional({
    enum: SHOWS,
    description:
      "online, offline: board trong sổ; pending: board chờ nhận, chỉ ADMIN, ENGINEER thấy; update: board trong sổ chưa chạy bản mới nhất " +
      "của chip và board của nó",
    example: "online",
  })
  @IsOptional()
  @IsIn(SHOWS)
  show?: Show;

  @ApiPropertyOptional(CHIP_DOC)
  @IsOptional()
  @IsIn(CHIPS)
  chip?: string;

  @ApiPropertyOptional({ format: "uuid", description: "Chỉ board đang dùng bộ lệnh này", example: "0b8f1c3e-7d2a-4f6b-9a1e-3c5d7e9f1a2b" })
  @IsOptional()
  @IsUUID()
  commandSetId?: string;

  @ApiPropertyOptional({ format: "uuid", description: "Chỉ board trong nhóm này (KẾ HOẠCH §10.5)", example: "2c4e6a8b-0d1f-4a3c-8e5b-7d9f1b3c5e7a" })
  @IsOptional()
  @IsUUID()
  group?: string;

  @ApiPropertyOptional({ format: "uuid", description: "Chỉ board của dự án này; USER không lọc được theo dự án (KẾ HOẠCH §10.6)", example: "7a1c3e5f-9b2d-4f6a-8c0e-2d4f6a8c0e1b" })
  @IsOptional()
  @IsUUID()
  project?: string;

  @ApiPropertyOptional({
    description: "true: chỉ board thu mẫu được, đã trong sổ và có loại board trong RECORDING_BOARDS của api (KẾ HOẠCH §10.7)",
    example: true,
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (value === "true" ? true : value === "false" ? false : value))
  @IsBoolean()
  recording?: boolean;
}

export class DevicePageView {
  @ApiProperty({ type: [DeviceView], description: "Các board của trang này" })
  rows!: DeviceView[];

  @ApiProperty({ description: "Số board khớp bộ lọc, dừng ở trần đếm", example: 128 })
  total!: number;

  @ApiProperty({ description: "false khi số đếm đã chạm trần và tổng thật còn lớn hơn", example: true })
  totalIsExact!: boolean;
}

export class ChipCountsView {
  @ApiProperty({ description: "Số board ESP32-S3", example: 12 })
  esp32s3!: number;

  @ApiProperty({ description: "Số board ESP32-S31", example: 3 })
  esp32s31!: number;
}

export class DeviceCountsView {
  @ApiProperty({ description: "Mọi board người gọi được thấy, kể cả board chờ nhận", example: 18 })
  all!: number;

  @ApiProperty({ description: "Board trong sổ đang online", example: 9 })
  online!: number;

  @ApiProperty({ description: "Board trong sổ đang offline", example: 6 })
  offline!: number;

  @ApiProperty({ description: "Board chờ nhận; luôn 0 với USER", example: 3 })
  pending!: number;

  @ApiProperty({ description: "Board trong sổ chưa chạy bản mới nhất của chip và board của nó (lọc update)", example: 2 })
  update!: number;

  @ApiProperty({ type: ChipCountsView, description: "Số board theo chip đã khai" })
  chips!: ChipCountsView;

  @ApiProperty({ type: () => [ProjectCountView], description: "Số board của mỗi dự án có board, cho lựa chọn của bộ lọc; rỗng với USER" })
  projects!: ProjectCountView[];
}

export class ProjectCountView extends DeviceProjectView {
  @ApiProperty({ description: "Số board của dự án trong phạm vi người gọi được thấy, kể cả board chờ nhận", example: 42 })
  count!: number;
}

export class UpdateDevicesDto {
  @ApiProperty({ type: [String], description: "Mã các board đổi cùng lúc", example: ["sr-30eda01e4630", "sr-3485188f7a70"] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BATCH_MAX)
  @Matches(DEVICE_ID, { each: true })
  deviceIds!: string[];

  @ApiPropertyOptional({ format: "uuid", nullable: true, description: "Chủ mới của cả loạt; null bỏ chủ; không gửi thì giữ chủ cũ", example: "5f0c2a7e-1d2b-4c3a-9e8f-1a2b3c4d5e6f" })
  @IsOptional()
  @IsUUID()
  ownerId?: string | null;

  @ApiPropertyOptional(CHIP_DOC)
  @IsOptional()
  @IsIn(CHIPS)
  chip?: string;

  @ApiPropertyOptional(BOARD_DOC)
  @IsOptional()
  @Matches(BOARD)
  board?: string;
}

export class UpdatedDevicesView {
  @ApiProperty({ type: [String], description: "Mã các board đã đổi; mã không có trong sổ thì không có ở đây", example: ["sr-30eda01e4630"] })
  updated!: string[];
}

// The two orders the web gives a camera; PREVIEW only streams frames to focus the lens by (KEHOACH 3.19, 10.6).
export const CAPTURE_MODES = ["PHOTO", "JOURNAL"] as const;
export type CaptureMode = (typeof CAPTURE_MODES)[number];

export class CaptureDto {
  @ApiProperty({
    enum: CAPTURE_MODES,
    description: "PHOTO chụp một ảnh và nhận diện trên chính ảnh ấy; JOURNAL làm như thế cùng một lời ghi chú nói sau tiếng bíp",
    example: "PHOTO",
  })
  @IsIn(CAPTURE_MODES)
  mode!: CaptureMode;
}

export class SetConfigDto {
  @ApiProperty({ maxLength: 31, description: "Khoá dạng vùng/khoá của device_cmd; board hiện nhận afe/ns_engine (KẾ HOẠCH §7.3)", example: "afe/ns_engine" })
  @IsString()
  @MaxLength(31)
  key!: string;

  @ApiProperty({ description: "Giá trị số nguyên; khoá nào nhận giá trị nào do board quyết, không nhận thì nó báo CONFIG_REFUSED", example: 1 })
  @IsInt()
  value!: number;
}

export class SetVolumeDto {
  @ApiProperty({ minimum: 0, maximum: 100, description: "Âm lượng, phần trăm; board giữ ở mức sàn APP_VOLUME_MIN_PERCENT nếu thấp hơn", example: 70 })
  @IsInt()
  @Min(0)
  @Max(100)
  value!: number;
}

export class WifiJoinDto {
  @ApiProperty({ minLength: 1, maxLength: 32, description: "Tên mạng Wi-Fi 2,4 GHz", example: "Nhà anh Ba" })
  @IsString()
  @Length(1, 32)
  ssid!: string;

  @ApiPropertyOptional({
    maxLength: 64,
    description: "Mật khẩu, chữ ASCII in được; bỏ trống cho mạng mở hay mạng board đã nhớ. api không lưu, không log, không ghi kiểm toán",
    example: "matkhau123",
  })
  @IsOptional()
  @IsString()
  @Matches(/^[ -~]{0,64}$/)
  password?: string;
}

export class WifiForgetDto {
  @ApiProperty({ minLength: 1, maxLength: 32, description: "Tên mạng board đã nhớ; không được là mạng đang nối", example: "Nhà cũ" })
  @IsString()
  @Length(1, 32)
  ssid!: string;
}

export class WebPinView {
  @ApiProperty({ description: "Mã PIN mới của trang board", example: "042817" })
  pin!: string;

  @ApiProperty({ description: "Đã gửi tới board chưa; board offline thì api gửi khi nó online lại", example: true })
  sent!: boolean;
}

export class SentView {
  @ApiProperty({
    format: "date-time",
    description: "Lúc api gửi lệnh lên broker, giờ UTC; board không trả lời lệnh đã nhận, chỉ báo lỗi bằng up/event",
    example: "2026-12-04T09:15:42.120Z",
  })
  sentAt!: string;
}

const BROKER_NAME_MAX = 64;
// A ticket is at most 512 characters (contracts/schema/board_ticket.schema.json), a batch token at most 128.
const BROKER_SECRET_MAX = 600;

export class BrokerLoginDto {
  @ApiProperty({ maxLength: BROKER_NAME_MAX, example: "sr-30eda01e4630", description: "Tên đăng nhập broker; của board là deviceId" })
  @IsString()
  @MaxLength(BROKER_NAME_MAX)
  username!: string;

  @ApiProperty({
    maxLength: BROKER_SECRET_MAX,
    example: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJzci0zMGVkYTAxZTQ2MzAifQ.c2lnbmF0dXJl",
    description: "Vé của board, mã lô, hay mật khẩu của bảng nội bộ EMQX",
  })
  @IsString()
  @MaxLength(BROKER_SECRET_MAX)
  password!: string;

  @ApiProperty({ maxLength: BROKER_NAME_MAX, example: "sr-30eda01e4630", description: "Client ID MQTT; board phải dùng đúng deviceId của nó" })
  @IsString()
  @MaxLength(BROKER_NAME_MAX)
  clientid!: string;
}

export class BrokerVerdictView {
  @ApiProperty({
    enum: ["allow", "deny", "ignore"],
    description: "allow cho vào, deny từ chối, ignore để bảng nội bộ của EMQX trả lời (tài khoản dịch vụ, board cũ)",
    example: "allow",
  })
  result!: "allow" | "deny" | "ignore";
}

export class TicketResetView {
  @ApiProperty({
    description: "EMQX đã quên các lần đăng nhập đã nhớ và đóng phiên đang mở của board chưa; false thì board giữ phiên tới khi tự rớt",
    example: true,
  })
  closed!: boolean;
}
