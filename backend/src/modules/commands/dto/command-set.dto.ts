import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { ActionKind, CommandSetKind } from "@prisma/client";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
  ValidateNested,
} from "class-validator";

import { OffsetPageDto } from "../../../common/dto/pagination.dto.js";
import { ClipCountView, SpokenLineView } from "../../activities/dto/activity.dto.js";
import { BATCH_MAX, DEVICE_ID } from "../../devices/dto/device.dto.js";
import { SET_STATES, type SetState } from "../command-rules.js";

// The bounds of contracts/schema/command_set.schema.json; the generated schema checks them again before a send.
export const COMMAND_ID = /^[a-z0-9_]{1,32}$/;
const TEXT_MAX = 64;
const COMMANDS_MAX = 64;
const ACTIVITIES_MAX = 12;
const REPLY_MAX = 160;
const ACTIVITY_EXAMPLE = "5d2c7b1a-3e4f-4a6b-8c9d-1e2f3a4b5c6d";
const ACTIVITIES_SAID =
  "Bộ ACTIVITIES: mã các loại việc của bộ, tới 12; bộ nào cũng có thêm Việc khác, gửi hay không gửi mã của nó. Có cả lệnh lẫn việc thì SET_MIXED";
const NAME_MAX = 64;
const NOTE_MAX = 200;
const SEARCH_MAX = 64;

export class CommandItemDto {
  @ApiProperty({ description: "Mã lệnh board báo lên khi nghe ra lệnh này: chữ thường, số, gạch dưới", example: "bat_den" })
  @Matches(COMMAND_ID)
  id!: string;

  @ApiProperty({ maxLength: TEXT_MAX, description: "Câu người dùng nói, viết như đọc", example: "bật đèn" })
  @IsString()
  @MinLength(1)
  @MaxLength(TEXT_MAX)
  text!: string;

  @ApiPropertyOptional({ description: "Mã câu board đáp, trong contracts/responses", example: "da_bat_den" })
  @IsOptional()
  @Matches(COMMAND_ID)
  response?: string;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: REPLY_MAX,
    description: "Câu board đọc sau khi làm lệnh này, chỉ gồm chữ và dấu , . ? !; trống thì đọc câu của response, không có cả hai thì bíp",
    example: "Đã bật đèn.",
  })
  @IsOptional()
  @IsString()
  @MaxLength(REPLY_MAX)
  reply?: string | null;
}

export class CreateCommandSetDto {
  @ApiProperty({ maxLength: NAME_MAX, description: "Tên bộ lệnh, không trùng bộ khác", example: "Phòng khách" })
  @IsString()
  @MinLength(1)
  @MaxLength(NAME_MAX)
  name!: string;

  @ApiPropertyOptional({ maxLength: NOTE_MAX, description: "Ghi chú cho người dùng bộ", example: "Đèn và quạt phòng khách" })
  @IsOptional()
  @IsString()
  @MaxLength(NOTE_MAX)
  note?: string;

  @ApiPropertyOptional({
    enum: CommandSetKind,
    enumName: "CommandSetKind",
    default: CommandSetKind.COMMANDS,
    description: "COMMANDS: lệnh làm ngay; ACTIVITIES: loại việc board dẫn để ghi nhật ký. Một bộ chỉ một loại, không đổi về sau",
    example: "COMMANDS",
  })
  @IsOptional()
  @IsEnum(CommandSetKind)
  kind?: CommandSetKind;

  @ApiPropertyOptional({ type: [CommandItemDto], description: "Bộ COMMANDS: các lệnh theo thứ tự, 1 tới 64; không trùng mã, không trùng câu" })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(COMMANDS_MAX)
  @ValidateNested({ each: true })
  @Type(() => CommandItemDto)
  commands?: CommandItemDto[];

  @ApiPropertyOptional({ type: [String], description: ACTIVITIES_SAID, example: [ACTIVITY_EXAMPLE] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(ACTIVITIES_MAX)
  @ArrayUnique()
  @IsUUID("all", { each: true })
  activityIds?: string[];
}

export class UpdateCommandSetDto {
  @ApiPropertyOptional({ maxLength: NAME_MAX, description: "Tên mới", example: "Phòng khách" })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(NAME_MAX)
  name?: string;

  @ApiPropertyOptional({ maxLength: NOTE_MAX, nullable: true, description: "Ghi chú mới; null bỏ ghi chú", example: "Đèn và quạt" })
  @IsOptional()
  @IsString()
  @MaxLength(NOTE_MAX)
  note?: string | null;

  @ApiPropertyOptional({ type: [CommandItemDto], description: "Toàn bộ các lệnh mới, thay các lệnh cũ" })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(COMMANDS_MAX)
  @ValidateNested({ each: true })
  @Type(() => CommandItemDto)
  commands?: CommandItemDto[];

  @ApiPropertyOptional({ type: [String], description: ACTIVITIES_SAID, example: [ACTIVITY_EXAMPLE] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(ACTIVITIES_MAX)
  @ArrayUnique()
  @IsUUID("all", { each: true })
  activityIds?: string[];
}

export class ReplyDto {
  @ApiProperty({ description: "Mã lệnh trong bộ", example: "bat_den" })
  @Matches(COMMAND_ID)
  commandId!: string;

  @ApiPropertyOptional({ nullable: true, maxLength: REPLY_MAX, description: "Câu board đọc; null là xoá câu tự viết", example: "Đã bật đèn." })
  @IsOptional()
  @IsString()
  @MaxLength(REPLY_MAX)
  text?: string | null;
}

export class ListCommandSetsDto extends OffsetPageDto {
  @ApiPropertyOptional({ maxLength: SEARCH_MAX, description: "Tìm trong tên bộ, không phân biệt dấu", example: "phong khach" })
  @IsOptional()
  @IsString()
  @MaxLength(SEARCH_MAX)
  search?: string;
}

export class SendCommandSetDto {
  @ApiProperty({ type: [String], description: "Mã các board nhận bộ này; board chưa trong sổ bị bỏ qua", example: ["sr-30eda01e4630"] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BATCH_MAX)
  @Matches(DEVICE_ID, { each: true })
  deviceIds!: string[];
}

export class UnknownObjectView {
  @ApiProperty({ description: "Tên lớp", example: "pesticide_fertilizer" })
  name!: string;

  @ApiProperty({ description: "Nhãn tiếng Việt", example: "phân thuốc" })
  label!: string;

  @ApiProperty({ type: [String], description: "Các việc đòi vật này: board bỏ vật khỏi luật nên chúng nhận ảnh bất kỳ", example: ["Bón phân"] })
  activities!: string[];
}

export class BetterVisionView {
  @ApiProperty({ format: "uuid", description: "Mã bản phát hành", example: "3c1e9f2a-5b7d-4e8f-a1b2-c3d4e5f6a7b8" })
  id!: string;

  @ApiProperty({ description: "Phiên bản ảnh thị giác biết đủ vật của bộ", example: "vis-63ed1ea4" })
  version!: string;
}

export class BoardCheckView {
  @ApiProperty({ description: "Mã board", example: "sr-30eda01e4630" })
  deviceId!: string;

  @ApiPropertyOptional({ nullable: true, description: "Tên board", example: "Board C số 2" })
  name!: string | null;

  @ApiProperty({ description: "Board đang nối broker hay không", example: true })
  online!: boolean;

  @ApiProperty({ description: "Firmware dùng được bộ này; false thì không gửi được cho tới khi cập nhật", example: true })
  ready!: boolean;

  @ApiProperty({ type: [UnknownObjectView], description: "Vật của bộ mà model nhận vật đang chạy trên board không biết" })
  unknown!: UnknownObjectView[];

  @ApiProperty({
    type: [String],
    description: "Các việc có ảnh mà model trên board không nhận ra vật nào trong số vật ảnh ấy đòi; khác rỗng thì không gửi được (SET_LACKS_OBJECTS)",
    example: ["Bón phân"],
  })
  emptied!: string[];

  @ApiPropertyOptional({ type: BetterVisionView, nullable: true, description: "Bản model mới nhất cho board này biết đủ mọi vật; null khi không thiếu vật nào hay chưa có bản như thế" })
  release!: BetterVisionView | null;

  @ApiPropertyOptional({ nullable: true, description: "Board có thẻ nhớ; không có thì chỉ bíp và không ghi được lời; null khi board chưa báo", example: true })
  card!: boolean | null;
}

export class SetCheckView {
  @ApiProperty({ description: "Số câu của bộ còn chờ giọng: gửi lúc này thì lần gửi chờ tới khi đọc xong", example: 2 })
  waiting!: number;

  @ApiProperty({ type: [String], description: "Các câu máy đọc giọng không đọc được: phải sửa chữ thì lần gửi mới đi", example: ["Mời chụp ảnh chai."] })
  failed!: string[];

  @ApiProperty({ description: "Máy đọc giọng đang chạy hay không", example: true })
  voiceOn!: boolean;

  @ApiProperty({ type: [BoardCheckView], description: "Từng board được hỏi; board chưa trong sổ không có mặt" })
  rows!: BoardCheckView[];
}

export class CommandItemView {
  @ApiProperty({ description: "Mã lệnh", example: "bat_den" })
  id!: string;

  @ApiProperty({ description: "Câu người dùng nói", example: "bật đèn" })
  text!: string;

  @ApiPropertyOptional({ nullable: true, description: "Mã câu board đáp", example: "da_bat_den" })
  response!: string | null;

  @ApiPropertyOptional({ type: SpokenLineView, nullable: true, description: "Câu board đọc sau khi làm lệnh; null là chỉ bíp" })
  reply!: SpokenLineView | null;

  @ApiProperty({ description: "Câu đáp do người viết, không phải câu của response", example: false })
  ownReply!: boolean;
}

export class CommandSetActivityView {
  @ApiProperty({ format: "uuid", description: "Mã loại việc", example: ACTIVITY_EXAMPLE })
  id!: string;

  @ApiProperty({ description: "Mã việc trên board", example: "bon_phan" })
  key!: string;

  @ApiProperty({ description: "Tên loại việc", example: "Bón phân" })
  name!: string;

  @ApiProperty({ description: "Câu gọi", example: "bón phân" })
  phrase!: string;

  @ApiProperty({ enum: ActionKind, enumName: "ActionKind", isArray: true, description: "Các hành động theo thứ tự", example: ["PHOTO", "NOTE"] })
  actions!: ActionKind[];
}

export class ReplyLineView extends SpokenLineView {
  @ApiProperty({ description: "Mã lệnh", example: "bat_den" })
  commandId!: string;

  @ApiProperty({ description: "Câu người dùng nói", example: "bật đèn" })
  command!: string;

  @ApiProperty({ description: "Câu đáp do người viết", example: false })
  own!: boolean;
}

export class ReplySetView {
  @ApiProperty({ format: "uuid", description: "Mã bộ lệnh", example: "0b8f1c3e-7d2a-4f6b-9a1e-3c5d7e9f1a2b" })
  id!: string;

  @ApiProperty({ description: "Tên bộ lệnh", example: "Phòng khách" })
  name!: string;

  @ApiProperty({ type: [ReplyLineView], description: "Các lệnh có câu đáp" })
  lines!: ReplyLineView[];
}

export class ReplySetsView {
  @ApiProperty({ type: [ReplySetView], description: "Các bộ có lệnh được đáp bằng giọng" })
  rows!: ReplySetView[];
}

export class CommandSetRowView {
  @ApiProperty({ format: "uuid", description: "Mã bộ lệnh", example: "0b8f1c3e-7d2a-4f6b-9a1e-3c5d7e9f1a2b" })
  id!: string;

  @ApiProperty({ description: "Tên bộ lệnh", example: "Phòng khách" })
  name!: string;

  @ApiProperty({ enum: CommandSetKind, enumName: "CommandSetKind", description: "COMMANDS: lệnh làm ngay; ACTIVITIES: loại việc", example: "COMMANDS" })
  kind!: CommandSetKind;

  @ApiPropertyOptional({ nullable: true, description: "Ghi chú", example: "Đèn và quạt phòng khách" })
  note!: string | null;

  @ApiProperty({ description: "Số lệnh trong bộ", example: 12 })
  commandCount!: number;

  @ApiProperty({ description: "Số loại việc trong bộ", example: 4 })
  activityCount!: number;

  @ApiProperty({ description: "Số board đang dùng bộ này", example: 3 })
  deviceCount!: number;

  @ApiProperty({ description: "Số board đang dùng bộ này mà chưa nhận bản sửa mới nhất", example: 1 })
  behindCount!: number;

  @ApiProperty({ format: "date-time", description: "Lần sửa cuối, giờ UTC", example: "2026-12-04T09:15:42.120Z" })
  updatedAt!: string;
}

export class SetBoardView {
  @ApiProperty({ description: "Mã board", example: "sr-30eda01e4630" })
  deviceId!: string;

  @ApiPropertyOptional({ nullable: true, description: "Tên board", example: "Phòng khách" })
  name!: string | null;
}

export class CommandSetListRowView extends CommandSetRowView {
  @ApiProperty({ type: [String], description: "Vài câu đầu board nghe khi dùng bộ này", example: ["bật đèn", "tắt đèn"] })
  phrases!: string[];

  @ApiProperty({ type: [SetBoardView], description: "Vài board đầu đang dùng bộ; tổng số ở deviceCount" })
  boards!: SetBoardView[];
}

export class CommandSetPageView {
  @ApiProperty({ type: [CommandSetListRowView], description: "Các bộ lệnh của trang này" })
  rows!: CommandSetListRowView[];

  @ApiProperty({ description: "Số bộ khớp tìm kiếm", example: 4 })
  total!: number;

  @ApiProperty({ description: "false khi số đếm đã chạm trần", example: true })
  totalIsExact!: boolean;
}

export class CommandSetDeviceView {
  @ApiProperty({ description: "Mã board", example: "sr-30eda01e4630" })
  deviceId!: string;

  @ApiPropertyOptional({ nullable: true, description: "Tên board", example: "Phòng khách" })
  name!: string | null;

  @ApiProperty({ description: "Board đang nối broker hay không", example: true })
  online!: boolean;

  @ApiProperty({ enum: SET_STATES, description: "Board đứng ở đâu với bộ này, như setState của board (KẾ HOẠCH §10.17)", example: "RUNNING" })
  state!: SetState;

  @ApiPropertyOptional({ type: ClipCountView, nullable: true, description: "Giọng board đã có trên tổng số nó cần; null khi board chưa báo" })
  clips!: ClipCountView | null;

  @ApiPropertyOptional({ nullable: true, description: "Mã board từ chối bộ đã gửi, kèm mã lệnh nếu có", example: "COMMANDS_INVALID:mo_den" })
  commandsRefusal!: string | null;
}

export class CommandSetView extends CommandSetRowView {
  @ApiProperty({ type: [CommandItemView], description: "Các lệnh theo thứ tự" })
  commands!: CommandItemView[];

  @ApiProperty({ type: [CommandSetActivityView], description: "Các loại việc của bộ, board dẫn từng hành động" })
  activities!: CommandSetActivityView[];

  @ApiProperty({ type: [CommandSetDeviceView], description: "Vài board đang dùng bộ, board chưa có bản mới trước" })
  devices!: CommandSetDeviceView[];
}

export class SkippedBoardView {
  @ApiProperty({ description: "Mã board không được gửi", example: "sr-3485188f7a70" })
  deviceId!: string;

  @ApiProperty({
    description: "FEATURE_MISSING: bộ loại việc mà firmware của board chưa dẫn việc được; SET_LACKS_OBJECTS: model trên board không nhận ra vật nào của một ảnh",
    example: "FEATURE_MISSING",
  })
  reason!: string;
}

export class SentView {
  @ApiProperty({ type: [String], description: "Mã các board đã được gửi bộ; board offline nhận khi nối lại", example: ["sr-30eda01e4630"] })
  sent!: string[];

  @ApiProperty({ type: [String], description: "Mã các board mà lần gửi còn chờ đọc xong giọng của bộ; api tự gửi khi câu cuối có giọng", example: [] })
  waiting!: string[];

  @ApiProperty({ type: [SkippedBoardView], description: "Các board không gửi được và vì sao" })
  skipped!: SkippedBoardView[];
}
