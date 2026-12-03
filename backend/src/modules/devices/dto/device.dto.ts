import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { DeviceStatus } from "@prisma/client";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
  ValidateNested,
} from "class-validator";

// The deviceId pattern of contracts/schema/status.schema.json: the broker's username for that board.
export const DEVICE_ID = /^[A-Za-z0-9_-]{4,32}$/;
const NAME_MAX = 64;
// The chips a model image is built for, as SRPIPE_CHIP names them (KEHOACH 10.1).
export const CHIPS = ["esp32s3", "esp32s31"] as const;
export const BOARD = /^[A-Za-z0-9_-]{1,16}$/;

const CHIP_DOC = { enum: CHIPS, description: "Chip của board: esp32s3 hay esp32s31", example: "esp32s3" } as const;
const BOARD_DOC = { description: "Loại board, như B hay C", example: "C" } as const;
// A batch past this goes in more than one request.
export const BATCH_MAX = 500;

export class DeviceOwnerView {
  @ApiProperty({ format: "uuid", description: "Mã tài khoản chủ board", example: "5f0c2a7e-1d2b-4c3a-9e8f-1a2b3c4d5e6f" })
  id!: string;

  @ApiProperty({ description: "Tên của chủ board", example: "Nhà anh Ba" })
  name!: string;

  @ApiProperty({ description: "Email của chủ board", example: "anhba@example.com" })
  email!: string;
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

  @ApiPropertyOptional({ type: DeviceOwnerView, nullable: true, description: "Người dùng cuối sở hữu board, nếu có" })
  owner!: DeviceOwnerView | null;

  @ApiPropertyOptional({ type: "object", additionalProperties: true, nullable: true, description: "heartbeat mới nhất, đúng như board gửi" })
  heartbeat!: object | null;

  @ApiPropertyOptional({ type: "object", additionalProperties: true, nullable: true, description: "sensors mới nhất của board C, đúng như board gửi" })
  sensors!: object | null;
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

  @ApiPropertyOptional({ description: "Email của tài khoản USER sẽ sở hữu board", example: "anhba@example.com" })
  @IsOptional()
  @IsEmail()
  ownerEmail?: string;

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

  @ApiProperty({ description: "Vì sao: OWNER_NOT_FOUND khi email chưa là tài khoản USER đang mở, DUPLICATE khi mã lặp trong lô", example: "OWNER_NOT_FOUND" })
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
}
