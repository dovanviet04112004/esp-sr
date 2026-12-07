import { ApiProperty } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { ArrayMaxSize, IsArray, IsBoolean, IsString, Matches, MaxLength, MinLength, ValidateNested } from "class-validator";

// The bounds of contracts/schema/speaker_set.schema.json: eight people, ids spk_ and 3 to 5 digits, names up to 31 characters.
const SPEAKERS_MAX = 8;
const SPEAKER_ID = /^spk_[0-9]{3,5}$/;
const NAME_MAX = 31;

export class SpeakerItemDto {
  @ApiProperty({ description: "Mã người nói trong danh sách của board", example: "spk_001" })
  @Matches(SPEAKER_ID)
  id!: string;

  @ApiProperty({ maxLength: NAME_MAX, description: "Tên để hiện", example: "Anh Ba" })
  @IsString()
  @MinLength(1)
  @MaxLength(NAME_MAX)
  name!: string;
}

export class SpeakerListDto {
  @ApiProperty({ description: "true thì board chỉ nhận lệnh của giọng đã có dấu giọng; false thì ai nói cũng nhận", example: true })
  @IsBoolean()
  check!: boolean;

  @ApiProperty({
    type: [SpeakerItemDto],
    maxItems: SPEAKERS_MAX,
    description: "Người giữ lại, với tên mới nếu đổi; người vắng bị board xoá dấu giọng ngay. Chỉ người board đang có, người mới vào qua nhóm giọng",
  })
  @IsArray()
  @ArrayMaxSize(SPEAKERS_MAX)
  @ValidateNested({ each: true })
  @Type(() => SpeakerItemDto)
  speakers!: SpeakerItemDto[];
}

export class SpeakerListSentView {
  @ApiProperty({ description: "version của danh sách vừa gửi: giờ Unix lúc gửi, nâng quá bản board đang giữ", example: 1796352000 })
  version!: number;

  @ApiProperty({ format: "date-time", description: "Lúc gửi lên broker, giờ UTC; board báo lại danh sách mới qua up/speakers", example: "2026-12-04T09:15:42.120Z" })
  sentAt!: string;
}
