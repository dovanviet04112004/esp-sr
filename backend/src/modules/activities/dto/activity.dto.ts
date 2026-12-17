import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { ActionKind } from "@prisma/client";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from "class-validator";

import { OffsetPageDto } from "../../../common/dto/pagination.dto.js";
import { JOURNAL_LINES, type JournalLineKey } from "../../../common/generated/journal.js";
import { LABEL } from "../../captures/dto/capture.dto.js";
import { BATCH_MAX, DEVICE_ID } from "../../devices/dto/device.dto.js";
import { VoiceStandingView } from "../../voices/dto/voice.dto.js";
import { PHOTO_CHECKS, type PhotoCheck } from "../activity-set.js";

// The bounds of contracts/schema/activity_set.schema.json; the generated schema checks them again before a send.
const PHRASE_MAX = 32;
const ACTIONS_MAX = 5;
const OBJECTS_MAX = 4;
const SKIP_MAX = 9;
const NAME_MAX = 48;
const LINE_MAX = 160;
const SEARCH_MAX = 64;
// What lang_vi reads: words alone, numbers written out.
const PHRASE = /^[\p{L}\p{M} ]+$/u;
const LINE_KEYS = Object.keys(JOURNAL_LINES) as JournalLineKey[];
const ID_EXAMPLE = "5d2c7b1a-3e4f-4a6b-8c9d-1e2f3a4b5c6d";
const OWN_LINE = "Câu tự viết, bỏ trống hay null thì dựng từ khuôn. Chỉ gồm chữ và dấu , . ? !; số viết bằng chữ";

export class ActivityActionDto {
  @ApiProperty({ enum: ActionKind, enumName: "ActionKind", description: "PHOTO: chụp ảnh; NOTE: ghi chú bằng lời. NOTE bỏ qua objects, checks và skipAfter", example: "PHOTO" })
  @IsEnum(ActionKind)
  kind!: ActionKind;

  @ApiPropertyOptional({
    type: [String],
    default: [],
    description: `Vật phải thấy trong ảnh, tên lớp tiếng Anh như model đặt (GET /activities/objects), tối đa ${OBJECTS_MAX}; thấy một vật là đủ, để trống là ảnh gì cũng được`,
    example: ["person"],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(OBJECTS_MAX)
  @ArrayUnique()
  @Matches(LABEL, { each: true })
  objects?: string[];

  @ApiPropertyOptional({
    enum: PHOTO_CHECKS,
    isArray: true,
    default: [],
    description: "Lỗi ảnh được chấm: tối, chói, chưa rõ nét, chụp xa quá, bị cắt mép. Hai lỗi cuối chỉ chấm khi ảnh đòi vật",
    example: ["DARK", "BLURRY", "CUT"],
  })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsIn(PHOTO_CHECKS, { each: true })
  checks?: PhotoCheck[];

  @ApiPropertyOptional({
    nullable: true,
    minimum: 0,
    maximum: SKIP_MAX,
    description: "Chụp chưa đạt bao nhiêu lần thì được bỏ qua: 0 là bỏ qua lúc nào cũng được, null là không cho bỏ qua",
    example: 3,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(SKIP_MAX)
  skipAfter?: number | null;

  @ApiPropertyOptional({ nullable: true, maxLength: LINE_MAX, description: `Câu mời chụp hay mời ghi chú. ${OWN_LINE}`, example: null })
  @IsOptional()
  @IsString()
  @MaxLength(LINE_MAX)
  sayAsk?: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: LINE_MAX, description: `Câu báo chưa thấy vật. ${OWN_LINE}`, example: null })
  @IsOptional()
  @IsString()
  @MaxLength(LINE_MAX)
  sayMissing?: string | null;
}

export class UpdateActivityDto {
  @ApiPropertyOptional({ maxLength: NAME_MAX, description: "Tên loại việc, không trùng việc khác", example: "Bón phân" })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(NAME_MAX)
  name?: string;

  @ApiPropertyOptional({ maxLength: PHRASE_MAX, description: "Câu gọi: nói sau từ đánh thức là vào việc. Chỉ gồm chữ, số viết bằng chữ", example: "bón phân" })
  @IsOptional()
  @IsString()
  @MaxLength(PHRASE_MAX)
  @Matches(PHRASE)
  phrase?: string;

  @ApiPropertyOptional({ description: "Việc đang bật mới nằm trong bộ gửi xuống board", example: true })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({ nullable: true, maxLength: LINE_MAX, description: `Câu vào việc. ${OWN_LINE}`, example: null })
  @IsOptional()
  @IsString()
  @MaxLength(LINE_MAX)
  sayOpen?: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: LINE_MAX, description: `Câu báo đã ghi xong. ${OWN_LINE}`, example: null })
  @IsOptional()
  @IsString()
  @MaxLength(LINE_MAX)
  sayDone?: string | null;

  @ApiPropertyOptional({ type: [ActivityActionDto], description: `Các hành động theo thứ tự, 1 tới ${ACTIONS_MAX}; gửi là thay toàn bộ` })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(ACTIONS_MAX)
  @ValidateNested({ each: true })
  @Type(() => ActivityActionDto)
  actions?: ActivityActionDto[];
}

export class CreateActivityDto extends UpdateActivityDto {
  @ApiProperty({ maxLength: NAME_MAX, description: "Tên loại việc, không trùng việc khác; mã việc sinh từ tên lúc tạo và không đổi về sau", example: "Bón phân" })
  @IsString()
  @MinLength(1)
  @MaxLength(NAME_MAX)
  declare name: string;

  @ApiProperty({ maxLength: PHRASE_MAX, description: "Câu gọi: nói sau từ đánh thức là vào việc. Chỉ gồm chữ, số viết bằng chữ", example: "bón phân" })
  @IsString()
  @MaxLength(PHRASE_MAX)
  @Matches(PHRASE)
  declare phrase: string;

  @ApiProperty({ type: [ActivityActionDto], description: `Các hành động theo thứ tự, 1 tới ${ACTIONS_MAX}` })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(ACTIONS_MAX)
  @ValidateNested({ each: true })
  @Type(() => ActivityActionDto)
  declare actions: ActivityActionDto[];
}

export class SharedLineDto {
  @ApiProperty({ enum: LINE_KEYS, description: "Câu nào trong các câu chung", example: "blurry" })
  @IsIn(LINE_KEYS)
  key!: JournalLineKey;

  @ApiPropertyOptional({ nullable: true, maxLength: LINE_MAX, description: "Chữ mới; null là về câu gốc của hợp đồng", example: "Ảnh bị mờ, mời chụp lại." })
  @IsOptional()
  @IsString()
  @MaxLength(LINE_MAX)
  text?: string | null;
}

export class SaveSharedLinesDto {
  @ApiProperty({ type: [SharedLineDto], description: "Các câu chung cần đổi; câu không nhắc tới giữ nguyên" })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(LINE_KEYS.length)
  @ArrayUnique((one: SharedLineDto) => one.key)
  @ValidateNested({ each: true })
  @Type(() => SharedLineDto)
  lines!: SharedLineDto[];
}

export const ACTIVITY_SLOTS = ["OPEN", "ASK", "MISSING", "DONE"] as const;
export type ActivitySlot = (typeof ACTIVITY_SLOTS)[number];

export class ActivityLineDto {
  @ApiProperty({
    enum: ACTIVITY_SLOTS,
    description: "Câu nào của việc: OPEN vào việc, ASK mời chụp hay mời ghi chú, MISSING chưa thấy vật, DONE đã ghi xong",
    example: "ASK",
  })
  @IsIn(ACTIVITY_SLOTS)
  slot!: ActivitySlot;

  @ApiPropertyOptional({ minimum: 0, maximum: ACTIONS_MAX - 1, description: "Hành động thứ mấy, đếm từ 0; chỉ đọc với ASK và MISSING", example: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(ACTIONS_MAX - 1)
  action?: number;

  @ApiPropertyOptional({ nullable: true, maxLength: LINE_MAX, description: OWN_LINE, example: "Mời chụp rõ nhãn bao phân." })
  @IsOptional()
  @IsString()
  @MaxLength(LINE_MAX)
  text?: string | null;
}

export class SendActivitiesDto {
  @ApiProperty({ type: [String], description: "Mã các board nhận bộ việc; board chưa trong sổ bị bỏ qua", example: ["sr-30eda01e4630"] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BATCH_MAX)
  @Matches(DEVICE_ID, { each: true })
  deviceIds!: string[];
}

export class ListActivityBoardsDto extends OffsetPageDto {
  @ApiPropertyOptional({ maxLength: SEARCH_MAX, description: "Tìm trong tên và mã board, không phân biệt dấu", example: "ruong phia dong" })
  @IsOptional()
  @IsString()
  @MaxLength(SEARCH_MAX)
  search?: string;
}

export class StartActivityDto {
  @ApiProperty({ description: "Mã việc trong bộ board đang giữ", example: "bon_phan" })
  @Matches(/^[a-z0-9_]{1,32}$/)
  key!: string;
}

export class SpokenLineView {
  @ApiProperty({ description: "Chữ board đọc, đã về dạng chuẩn", example: "Mời chụp ảnh phân thuốc." })
  text!: string;

  @ApiProperty({ type: VoiceStandingView, description: "Giọng của câu này đang ở đâu" })
  voice!: VoiceStandingView;
}

export class ActivityObjectView {
  @ApiProperty({ description: "Tên lớp như model đặt", example: "pesticide_fertilizer" })
  name!: string;

  @ApiProperty({ description: "Tên tiếng Việt, hay chính tên lớp khi chưa có nhãn", example: "phân thuốc" })
  label!: string;
}

export class ActivityActionView {
  @ApiProperty({ enum: ActionKind, enumName: "ActionKind", description: "PHOTO: chụp ảnh; NOTE: ghi chú bằng lời", example: "PHOTO" })
  kind!: ActionKind;

  @ApiProperty({ type: [ActivityObjectView], description: "Vật phải thấy, một vật là đủ; trống là ảnh gì cũng được" })
  objects!: ActivityObjectView[];

  @ApiProperty({ enum: PHOTO_CHECKS, isArray: true, description: "Lỗi ảnh được chấm", example: ["DARK", "BLURRY"] })
  checks!: PhotoCheck[];

  @ApiPropertyOptional({ nullable: true, description: "Chưa đạt bao nhiêu lần thì được bỏ qua; 0 là lúc nào cũng được, null là không cho", example: 3 })
  skipAfter!: number | null;

  @ApiPropertyOptional({ nullable: true, description: "Câu mời người ta tự viết; null là dựng từ khuôn", example: null })
  sayAsk!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Câu chưa thấy vật người ta tự viết; null là dựng từ khuôn", example: null })
  sayMissing!: string | null;

  @ApiProperty({ type: SpokenLineView, description: "Câu mời như board sẽ đọc" })
  ask!: SpokenLineView;

  @ApiPropertyOptional({ type: SpokenLineView, nullable: true, description: "Câu báo chưa thấy vật; null khi hành động không đòi vật" })
  missing!: SpokenLineView | null;
}

export class ActivityView {
  @ApiProperty({ format: "uuid", description: "Mã bản ghi", example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ description: "Mã việc trên board và trong bản ghi, không đổi", example: "bon_phan" })
  key!: string;

  @ApiProperty({ description: "Tên loại việc", example: "Bón phân" })
  name!: string;

  @ApiProperty({ description: "Câu gọi", example: "bón phân" })
  phrase!: string;

  @ApiProperty({ description: "Việc đang bật", example: true })
  enabled!: boolean;

  @ApiPropertyOptional({ nullable: true, description: "Câu vào việc người ta tự viết", example: null })
  sayOpen!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Câu đã ghi xong người ta tự viết", example: null })
  sayDone!: string | null;

  @ApiProperty({ type: SpokenLineView, description: "Câu vào việc như board sẽ đọc" })
  open!: SpokenLineView;

  @ApiProperty({ type: SpokenLineView, description: "Câu đã ghi xong" })
  done!: SpokenLineView;

  @ApiProperty({ type: [ActivityActionView], description: "Các hành động theo thứ tự" })
  actions!: ActivityActionView[];

  @ApiProperty({ description: "Số lượt làm việc đã ghi của việc này", example: 14 })
  entries!: number;

  @ApiProperty({ format: "date-time", description: "Lần sửa cuối, giờ UTC", example: "2026-12-17T07:15:42.120Z" })
  updatedAt!: string;
}

export class VoiceSummaryView {
  @ApiProperty({ description: "Container đọc giọng có hỏi việc trong 30 giây qua", example: true })
  on!: boolean;

  @ApiProperty({ description: "Số câu còn chờ giọng", example: 2 })
  waiting!: number;

  @ApiProperty({ description: "Số câu đọc ba lần không được, chờ sửa chữ", example: 0 })
  failed!: number;
}

export class ActivityListView {
  @ApiProperty({ type: [ActivityView], description: "Mọi loại việc, việc tạo trước đứng trước" })
  rows!: ActivityView[];

  @ApiProperty({ type: VoiceSummaryView, description: "Giọng của các việc đang bật và các câu chung" })
  voice!: VoiceSummaryView;

  @ApiProperty({ description: "Số board có tính năng này mà chưa được gửi bản hiện tại", example: 1 })
  behind!: number;
}

export class SharedLineView extends SpokenLineView {
  @ApiProperty({ enum: LINE_KEYS, description: "Câu nào", example: "blurry" })
  key!: JournalLineKey;

  @ApiProperty({ description: "Câu gốc của hợp đồng", example: "Ảnh bị mờ, mời chụp lại." })
  original!: string;
}

export class SharedLinesView {
  @ApiProperty({ type: [SharedLineView], description: "Các câu mọi việc dùng chung, theo thứ tự của hợp đồng" })
  rows!: SharedLineView[];
}

export class ObjectChoiceView extends ActivityObjectView {
  @ApiProperty({ description: "Số board có camera mà model đang chạy không biết vật này; board ấy bỏ vật khỏi luật", example: 1 })
  missing!: number;

  @ApiProperty({ type: [String], description: "Tên hay mã vài board trong số ấy", example: ["Board C ruộng đông"] })
  missingOn!: string[];
}

export class ObjectChoicesView {
  @ApiProperty({ type: [ObjectChoiceView], description: "Vật model trên các board nhận ra, theo nhãn tiếng Việt" })
  rows!: ObjectChoiceView[];
}

export class ActivityOptionView {
  @ApiProperty({ format: "uuid", description: "Mã bản ghi của loại việc", example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ description: "Mã việc", example: "bon_phan" })
  key!: string;

  @ApiProperty({ description: "Tên loại việc", example: "Bón phân" })
  name!: string;

  @ApiProperty({ type: [String], description: "Mọi vật các ảnh của việc này đòi, để web gợi ý khi gắn việc", example: ["pesticide_fertilizer"] })
  objects!: string[];
}

export class ActivityOptionsView {
  @ApiProperty({ type: [ActivityOptionView], description: "Các loại việc đang bật" })
  rows!: ActivityOptionView[];
}

export class ClipCountView {
  @ApiProperty({ description: "Số câu đã nằm trên thẻ của board", example: 23 })
  held!: number;

  @ApiProperty({ description: "Số câu các bộ của board cần", example: 25 })
  wanted!: number;
}

export class ActivityBoardView {
  @ApiProperty({ description: "Mã board", example: "sr-30eda01e4630" })
  deviceId!: string;

  @ApiPropertyOptional({ nullable: true, description: "Tên board", example: "Board C ruộng đông" })
  name!: string | null;

  @ApiProperty({ description: "Board đang nối broker hay không", example: true })
  online!: boolean;

  @ApiPropertyOptional({ format: "date-time", nullable: true, description: "Lần gửi cuối, giờ UTC; null khi chưa gửi lần nào", example: "2026-12-17T07:15:42.120Z" })
  sentAt!: string | null;

  @ApiProperty({ description: "Board chưa được gửi bản hiện tại", example: true })
  behind!: boolean;

  @ApiPropertyOptional({ nullable: true, description: "Mã board từ chối bộ đã gửi, kèm mã việc nếu có", example: "ACTIVITIES_INVALID:bon_phan" })
  refusal!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Vì sao không gửi được lúc này: trùng câu với bộ lệnh của board, hay quá nhiều câu", example: null })
  clash!: string | null;

  @ApiProperty({ type: [String], description: "Nhãn các vật trong luật mà model của board này không biết; board bỏ chúng khỏi luật", example: [] })
  unknown!: string[];

  @ApiPropertyOptional({ type: ClipCountView, nullable: true, description: "Giọng board đang giữ, theo heartbeat mới nhất; null khi board chưa báo" })
  clips!: ClipCountView | null;
}

export class ActivityBoardPageView {
  @ApiProperty({ type: [ActivityBoardView], description: "Các board có tính năng ghi nhật ký theo việc, board chưa có bản mới trước" })
  rows!: ActivityBoardView[];

  @ApiProperty({ description: "Số board khớp tìm kiếm", example: 3 })
  total!: number;

  @ApiProperty({ description: "false khi số đếm đã chạm trần", example: true })
  totalIsExact!: boolean;
}

export class SkippedBoardView {
  @ApiProperty({ description: "Mã board không được gửi", example: "sr-3485188f7a70" })
  deviceId!: string;

  @ApiProperty({ description: "Mã lý do, kèm mã việc khi trùng câu", example: "FEATURE_MISSING" })
  reason!: string;
}

export class ActivitiesSentView {
  @ApiProperty({ type: [String], description: "Mã các board đã được gửi bộ việc; board offline nhận khi nối lại", example: ["sr-30eda01e4630"] })
  sent!: string[];

  @ApiProperty({ type: [SkippedBoardView], description: "Các board không gửi được và vì sao" })
  skipped!: SkippedBoardView[];
}

export class BoardActivityView {
  @ApiProperty({ description: "Mã việc, để bắt đầu từ web", example: "bon_phan" })
  key!: string;

  @ApiProperty({ description: "Tên loại việc lúc gửi", example: "Bón phân" })
  name!: string;

  @ApiProperty({ description: "Câu gọi", example: "bón phân" })
  phrase!: string;

  @ApiProperty({ enum: ActionKind, enumName: "ActionKind", isArray: true, description: "Các hành động theo thứ tự", example: ["PHOTO", "NOTE"] })
  actions!: ActionKind[];
}

export class BoardActivitiesView {
  @ApiProperty({ type: [BoardActivityView], description: "Các việc trong bộ gửi cuối cho board này" })
  rows!: BoardActivityView[];

  @ApiPropertyOptional({ format: "date-time", nullable: true, description: "Lần gửi cuối, giờ UTC; null khi chưa gửi lần nào", example: "2026-12-17T07:15:42.120Z" })
  sentAt!: string | null;

  @ApiProperty({ description: "Bộ việc đã đổi từ lần gửi ấy", example: false })
  behind!: boolean;

  @ApiPropertyOptional({ nullable: true, description: "Mã board từ chối bộ đã gửi; USER không thấy", example: null })
  refusal!: string | null;

  @ApiPropertyOptional({ type: ClipCountView, nullable: true, description: "Giọng board đang giữ, theo heartbeat mới nhất; null khi board chưa báo" })
  clips!: ClipCountView | null;
}
