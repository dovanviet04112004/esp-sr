import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { ConsentPurpose, SpeakerGender, SpeakerRegion } from "@prisma/client";
import { Transform, Type } from "class-transformer";
import {
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";

import { OffsetPageDto } from "../../../common/dto/pagination.dto.js";

const SEARCH_MAX = 64;
const NAME_MAX = 80;
const NOTE_MAX = 500;
const SCOPE_MAX = 500;
const YEAR_MIN = 1900;
const YEAR_MAX = 2100;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const ID_EXAMPLE = "7c2e1f3a-4b5d-4e6f-8a9b-0c1d2e3f4a5b";

/** Where a speaker's consents stand today: VALID lets them record (KEHOACH 1.4). */
export const CONSENT_STATES = ["VALID", "EXPIRED", "REVOKED", "NONE"] as const;
export type ConsentState = (typeof CONSENT_STATES)[number];

const squeezed = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim().replace(/\s+/g, " ") : value);

export class ConsentDto {
  @ApiProperty({
    enum: ConsentPurpose,
    enumName: "ConsentPurpose",
    isArray: true,
    description: "Mục đích người nói đồng ý: TRAINING học, EVALUATION thử, SPEAKER_ID nhận người nói",
    example: ["TRAINING", "EVALUATION"],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayUnique()
  @IsEnum(ConsentPurpose, { each: true })
  purposes!: ConsentPurpose[];

  @ApiProperty({ maxLength: SCOPE_MAX, description: "Phạm vi bằng lời, như trên phiếu", example: "Thu câu lệnh để huấn luyện model của board trong công ty" })
  @Transform(squeezed)
  @IsString()
  @Matches(/\S/, { message: "scope holds a word" })
  @MaxLength(SCOPE_MAX)
  scope!: string;

  @ApiProperty({ description: "Ngày ký, YYYY-MM-DD", example: "2026-12-05" })
  @Matches(ISO_DAY)
  signedOn!: string;

  @ApiPropertyOptional({ description: "Ngày hết hạn, YYYY-MM-DD; trống là không hạn", example: "2027-12-05" })
  @IsOptional()
  @Matches(ISO_DAY)
  expiresOn?: string;
}

class SpeakerFields {
  @ApiPropertyOptional({ enum: SpeakerGender, enumName: "SpeakerGender", description: "Giọng nam (MALE) hay nữ (FEMALE)", example: "FEMALE" })
  @IsOptional()
  @IsEnum(SpeakerGender)
  gender?: SpeakerGender;

  @ApiPropertyOptional({ enum: SpeakerRegion, enumName: "SpeakerRegion", description: "Vùng giọng: BAC, TRUNG, NAM", example: "BAC" })
  @IsOptional()
  @IsEnum(SpeakerRegion)
  region?: SpeakerRegion;

  @ApiPropertyOptional({ minimum: YEAR_MIN, maximum: YEAR_MAX, description: "Năm sinh, để chia tập theo tuổi", example: 1990 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(YEAR_MIN)
  @Max(YEAR_MAX)
  birthYear?: number;

  @ApiPropertyOptional({ maxLength: NOTE_MAX, description: "Ghi chú, như micro thường dùng", example: "Giọng trầm, hay đọc nhanh" })
  @IsOptional()
  @IsString()
  @MaxLength(NOTE_MAX)
  note?: string;
}

export class CreateSpeakerDto extends SpeakerFields {
  @ApiProperty({ maxLength: NAME_MAX, description: "Tên thật; tệp chỉ mang mã spk_NNN", example: "Nguyễn Văn An" })
  @Transform(squeezed)
  @IsString()
  @Matches(/\S/, { message: "name holds a word" })
  @MaxLength(NAME_MAX)
  name!: string;

  @ApiProperty({ type: ConsentDto, description: "Phiếu đồng ý ký cùng lúc; không phiếu thì không thu được (KẾ HOẠCH §1.4)" })
  @ValidateNested()
  @Type(() => ConsentDto)
  consent!: ConsentDto;
}

export class UpdateSpeakerDto extends SpeakerFields {
  @ApiPropertyOptional({ maxLength: NAME_MAX, description: "Tên thật mới", example: "Nguyễn Văn An" })
  @IsOptional()
  @Transform(squeezed)
  @IsString()
  @Matches(/\S/, { message: "name holds a word" })
  @MaxLength(NAME_MAX)
  name?: string;
}

export class ListSpeakersDto extends OffsetPageDto {
  @ApiPropertyOptional({ maxLength: SEARCH_MAX, description: "Tìm trong tên (không phân biệt dấu) và mã spk_NNN", example: "an" })
  @IsOptional()
  @IsString()
  @MaxLength(SEARCH_MAX)
  search?: string;

  @ApiPropertyOptional({ enum: CONSENT_STATES, description: "VALID: phiếu còn hiệu lực; EXPIRED, REVOKED: hết hạn, đã rút; NONE: chưa có phiếu", example: "VALID" })
  @IsOptional()
  @IsIn(CONSENT_STATES)
  consent?: ConsentState;

  @ApiPropertyOptional({ enum: SpeakerGender, enumName: "SpeakerGender", description: "Chỉ giọng nam hay chỉ giọng nữ", example: "FEMALE" })
  @IsOptional()
  @IsEnum(SpeakerGender)
  gender?: SpeakerGender;

  @ApiPropertyOptional({ enum: SpeakerRegion, enumName: "SpeakerRegion", description: "Chỉ giọng vùng này", example: "NAM" })
  @IsOptional()
  @IsEnum(SpeakerRegion)
  region?: SpeakerRegion;
}

export class ConsentView {
  @ApiProperty({ format: "uuid", description: "Mã phiếu", example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ enum: ConsentPurpose, enumName: "ConsentPurpose", isArray: true, description: "Mục đích được đồng ý", example: ["TRAINING"] })
  purposes!: ConsentPurpose[];

  @ApiProperty({ description: "Phạm vi bằng lời", example: "Thu câu lệnh để huấn luyện model của board trong công ty" })
  scope!: string;

  @ApiProperty({ description: "Ngày ký", example: "2026-12-05" })
  signedOn!: string;

  @ApiPropertyOptional({ nullable: true, description: "Ngày hết hạn; null là không hạn", example: null })
  expiresOn!: string | null;

  @ApiPropertyOptional({ format: "date-time", nullable: true, description: "Lúc rút phiếu, giờ UTC", example: null })
  revokedAt!: string | null;

  @ApiProperty({ enum: CONSENT_STATES, description: "Phiếu đứng đâu hôm nay", example: "VALID" })
  state!: ConsentState;

  @ApiPropertyOptional({ nullable: true, description: "Tên người ghi phiếu vào sổ", example: "Kỹ sư Một" })
  recordedBy!: string | null;
}

export class SpeakerRowView {
  @ApiProperty({ format: "uuid", description: "Mã người nói trong sổ", example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ description: "Mã spk_NNN, thứ duy nhất tệp mang", example: "spk_007" })
  code!: string;

  @ApiPropertyOptional({ nullable: true, description: "Tên thật; null khi giọng đã xoá theo yêu cầu", example: "Nguyễn Văn An" })
  name!: string | null;

  @ApiPropertyOptional({ enum: SpeakerGender, enumName: "SpeakerGender", nullable: true, description: "Giọng nam hay nữ", example: "FEMALE" })
  gender!: SpeakerGender | null;

  @ApiPropertyOptional({ enum: SpeakerRegion, enumName: "SpeakerRegion", nullable: true, description: "Vùng giọng", example: "BAC" })
  region!: SpeakerRegion | null;

  @ApiPropertyOptional({ nullable: true, description: "Năm sinh", example: 1990 })
  birthYear!: number | null;


  @ApiProperty({ enum: CONSENT_STATES, description: "Phiếu tốt nhất của người nói đứng đâu hôm nay", example: "VALID" })
  consent!: ConsentState;

  @ApiProperty({ description: "Số mẫu đã thu", example: 40 })
  samples!: number;

  @ApiProperty({ description: "Số mẫu được nhận", example: 31 })
  accepted!: number;

  @ApiPropertyOptional({ format: "date-time", nullable: true, description: "Lúc xoá giọng theo yêu cầu, giờ UTC", example: null })
  erasedAt!: string | null;
}

export class SpeakerVoiceprintView {
  @ApiProperty({ description: "Bộ trích của service speaker đã tính dấu giọng này, kèm 8 ký tự đầu sha256 của checkpoint", example: "redimnet_m@1e0716c2" })
  model!: string;

  @ApiProperty({ description: "Tổng độ dài các đoạn văn đã đọc, ms", example: 52000 })
  speechMs!: number;

  @ApiProperty({ format: "date-time", description: "Lúc tính, giờ UTC", example: "2026-12-18T05:00:00.000Z" })
  createdAt!: string;

  @ApiProperty({ description: "Đây là bộ trích service đang chạy, nên dấu giọng này đang được dùng", example: true })
  current!: boolean;
}

export class SpeakerBoardView {
  @ApiProperty({ description: "Mã board", example: "esp-sr-a1b2" })
  deviceId!: string;

  @ApiPropertyOptional({ nullable: true, description: "Tên board", example: "Vườn sau" })
  name!: string | null;

  @ApiProperty({ format: "date-time", description: "Lúc vào danh sách người dùng của board, giờ UTC" })
  addedAt!: string;

  @ApiPropertyOptional({ format: "date-time", nullable: true, description: "Lúc thôi dùng board; null khi vẫn dùng (KẾ HOẠCH §10.18)", example: null })
  removedAt!: string | null;
}

export class SpeakerView extends SpeakerRowView {
  @ApiPropertyOptional({ nullable: true, description: "Ghi chú", example: "Giọng trầm, hay đọc nhanh" })
  note!: string | null;

  @ApiProperty({ type: [ConsentView], description: "Mọi phiếu, mới ký trước" })
  consents!: ConsentView[];

  @ApiProperty({ description: "Số mẫu chờ người duyệt", example: 3 })
  review!: number;

  @ApiProperty({ description: "Số mẫu bị bỏ", example: 6 })
  rejected!: number;

  @ApiProperty({ format: "date-time", description: "Lúc thêm vào sổ, giờ UTC", example: "2026-12-05T02:15:00.000Z" })
  createdAt!: string;

  @ApiProperty({ type: [SpeakerVoiceprintView], description: "Dấu giọng máy chủ của người này, mỗi bộ trích một dấu (KẾ HOẠCH §10.18)" })
  voiceprints!: SpeakerVoiceprintView[];

  @ApiProperty({ type: [SpeakerBoardView], description: "Các board người này là người dùng, đang dùng trước, rồi board đã thôi dùng" })
  boards!: SpeakerBoardView[];

  @ApiPropertyOptional({ nullable: true, description: "Mã người này trước khi rời board rồi được thêm lại thành người mới (KẾ HOẠCH §10.18)", example: "spk_004" })
  formerCode!: string | null;
}

export class SpeakerPageView {
  @ApiProperty({ type: [SpeakerRowView], description: "Người nói của trang, mã mới trước" })
  rows!: SpeakerRowView[];

  @ApiProperty({ description: "Số người nói khớp bộ lọc", example: 12 })
  total!: number;
}

export class GenderCountsView {
  @ApiProperty({ description: "Giọng nam", example: 12 })
  MALE!: number;

  @ApiProperty({ description: "Giọng nữ", example: 18 })
  FEMALE!: number;

  @ApiProperty({ description: "Chưa ghi giọng", example: 2 })
  unknown!: number;
}

export class RegionCountsView {
  @ApiProperty({ description: "Miền Bắc", example: 10 })
  BAC!: number;

  @ApiProperty({ description: "Miền Trung", example: 5 })
  TRUNG!: number;

  @ApiProperty({ description: "Miền Nam", example: 15 })
  NAM!: number;

  @ApiProperty({ description: "Chưa ghi vùng", example: 2 })
  unknown!: number;
}

export class SpeakerCountsView {
  @ApiProperty({ description: "Mọi người nói trong sổ", example: 12 })
  all!: number;

  @ApiProperty({ description: "Có phiếu còn hiệu lực", example: 9 })
  VALID!: number;

  @ApiProperty({ description: "Phiếu tốt nhất đã hết hạn", example: 1 })
  EXPIRED!: number;

  @ApiProperty({ description: "Mọi phiếu đã rút", example: 1 })
  REVOKED!: number;

  @ApiProperty({ description: "Chưa có phiếu", example: 1 })
  NONE!: number;

  @ApiProperty({ type: GenderCountsView, description: "Người chưa bị xoá giọng theo giọng nam, nữ, chưa ghi" })
  gender!: GenderCountsView;

  @ApiProperty({ type: RegionCountsView, description: "Người chưa bị xoá giọng theo vùng giọng, chưa ghi" })
  region!: RegionCountsView;
}

export class ErasedSpeakerView {
  @ApiProperty({ description: "Số mẫu đã xoá", example: 40 })
  samples!: number;

  @ApiProperty({ description: "Số tệp đã xoá khỏi bucket samples", example: 40 })
  files!: number;

  @ApiProperty({ description: "Số dataset chứa giọng ấy vừa bị đánh dấu rút, không dựng được nữa", example: 1 })
  datasets!: number;
}
