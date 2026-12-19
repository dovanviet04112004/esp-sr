import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { VisionSwitchStep } from "@prisma/client";
import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsInt, IsOptional, IsString, IsUUID, Matches, MaxLength, Max, Min, ValidateIf, ValidateNested } from "class-validator";

import { ACTIVITIES_MAX } from "../../activities/activities.service.js";
import { ACTIONS_MAX, LINE_MAX, OBJECTS_MAX } from "../../activities/dto/activity.dto.js";

const RELEASE_ID_EXAMPLE = "3c1e9f2a-5b7d-4e8f-a1b2-c3d4e5f6a7b8";
const ACTIVITY_ID_EXAMPLE = "7d2c4b1e-9a3f-4c6d-8e5b-1f2a3b4c5d6e";
const SET_ID_EXAMPLE = "0b8f1c3e-7d2a-4f6b-9a1e-3c5d7e9f1a2b";
const PICKS_MAX = ACTIVITIES_MAX * ACTIONS_MAX;
const OWN_LINE = "Vắng thì giữ câu đang có; null hay trống thì máy tự ghép tên vật. Chỉ gồm chữ và dấu , . ? !; ghi khi board đã chạy model mới";

export class VisionPickDto {
  @ApiProperty({ format: "uuid", description: "Mã loại việc", example: ACTIVITY_ID_EXAMPLE })
  @IsUUID()
  activityId!: string;

  @ApiProperty({ description: "Thứ tự hành động chụp ảnh trong việc, từ 0", example: 0, minimum: 0, maximum: ACTIONS_MAX - 1 })
  @IsInt()
  @Min(0)
  @Max(ACTIONS_MAX - 1)
  position!: number;

  @ApiProperty({
    type: [String],
    description: `Tên lớp của model mới thêm vào ảnh ấy, ít nhất một; cộng vật đang đòi không quá ${OBJECTS_MAX}`,
    example: ["fertilizer_bag"],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(OBJECTS_MAX)
  @IsString({ each: true })
  @MaxLength(31, { each: true })
  @Matches(/^[^\u0000-\u001f]+$/, { each: true })
  objects!: string[];

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: LINE_MAX, description: `Câu mời chụp của ảnh. ${OWN_LINE}`, example: "Mời chụp bao phân." })
  @IsOptional()
  @IsString()
  @MaxLength(LINE_MAX)
  sayAsk?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: LINE_MAX, description: `Câu báo chưa thấy vật. ${OWN_LINE}`, example: null })
  @IsOptional()
  @IsString()
  @MaxLength(LINE_MAX)
  sayMissing?: string | null;
}

export class StartVisionSwitchDto {
  @ApiProperty({ format: "uuid", description: "Mã bản phát hành VISION board sẽ đổi sang", example: RELEASE_ID_EXAMPLE })
  @IsUUID()
  releaseId!: string;

  @ApiPropertyOptional({
    type: [VisionPickDto],
    description: "Cách Sửa ảnh bị trống: vật chọn cho từng ảnh mà model mới sẽ để trống vật, mỗi ảnh một dòng. Đúng một trong picks và setId",
  })
  @ValidateIf((body: StartVisionSwitchDto) => body.setId === undefined || body.picks !== undefined)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(PICKS_MAX)
  @ValidateNested({ each: true })
  @Type(() => VisionPickDto)
  picks?: VisionPickDto[];

  @ApiPropertyOptional({
    format: "uuid",
    description: "Cách Đổi sang bộ việc khác: mã bộ việc board chuyển sang ngay khi chạy model mới. Đúng một trong picks và setId",
    example: SET_ID_EXAMPLE,
  })
  @IsOptional()
  @IsUUID()
  setId?: string;
}

export class VisionPlanQueryDto {
  @ApiProperty({ format: "uuid", description: "Mã bản phát hành VISION định đổi sang", example: RELEASE_ID_EXAMPLE })
  @IsUUID()
  releaseId!: string;
}

export class VisionClassView {
  @ApiProperty({ description: "Tên lớp tiếng Anh như model đặt", example: "fertilizer_bag" })
  name!: string;

  @ApiProperty({ type: String, nullable: true, description: "Nhãn tiếng Việt của lớp, trống khi chưa ai đặt", example: "bao phân" })
  label!: string | null;
}

export class PictureView {
  @ApiProperty({ format: "uuid", description: "Mã loại việc", example: ACTIVITY_ID_EXAMPLE })
  activityId!: string;

  @ApiProperty({ description: "Tên loại việc", example: "Bón phân" })
  activityName!: string;

  @ApiProperty({ description: "Thứ tự hành động chụp ảnh trong việc, từ 0", example: 0 })
  position!: number;

  @ApiProperty({ type: [String], description: "Tên lớp của các vật", example: ["bottle"] })
  objects!: string[];
}

/** objects: what the picture asks for, none of which the new model knows. */
export class EmptiedPictureView extends PictureView {
  @ApiProperty({ type: String, nullable: true, description: "Câu mời chụp tự viết của ảnh, null khi máy tự ghép tên vật", example: "Mời chụp chai thuốc." })
  sayAsk!: string | null;

  @ApiProperty({ type: String, nullable: true, description: "Câu báo chưa thấy vật tự viết của ảnh, null khi máy tự ghép tên vật", example: null })
  sayMissing!: string | null;
}

export class VisionSetView {
  @ApiProperty({ format: "uuid", description: "Mã bộ việc", example: SET_ID_EXAMPLE })
  id!: string;

  @ApiProperty({ description: "Tên bộ việc", example: "Vườn bưởi" })
  name!: string;

  @ApiProperty({ description: "Số loại việc trong bộ", example: 6 })
  activities!: number;

  @ApiProperty({ description: "Số ảnh model mới sẽ để trống vật; khác 0 thì không chuyển sang được", example: 0 })
  emptied!: number;
}

export class VisionPlanView {
  @ApiProperty({ format: "uuid", description: "Mã bản phát hành", example: RELEASE_ID_EXAMPLE })
  releaseId!: string;

  @ApiProperty({ description: "Phiên bản ảnh thị giác của bản", example: "vis-63ed1ea4" })
  version!: string;

  @ApiProperty({ type: [VisionClassView], description: "Các lớp model mới nhận ra" })
  classes!: VisionClassView[];

  @ApiProperty({ type: [EmptiedPictureView], description: "Các ảnh trong bộ việc của board mà model mới sẽ để trống vật; rỗng thì mời thẳng được" })
  pictures!: EmptiedPictureView[];

  @ApiProperty({ type: [VisionSetView], description: "Các bộ việc khác board chuyển sang được, theo tên; bộ chưa có việc nào không kể" })
  sets!: VisionSetView[];
}

export class VisionTargetView {
  @ApiProperty({ format: "uuid", description: "Mã bộ việc", example: SET_ID_EXAMPLE })
  id!: string;

  @ApiProperty({ description: "Tên bộ việc", example: "Vườn bưởi" })
  name!: string;
}

export class VisionSwitchView {
  @ApiProperty({ format: "uuid", description: "Mã lần đổi", example: "5b8e2f1a-3c4d-4e5f-9a0b-1c2d3e4f5a6b" })
  id!: string;

  @ApiProperty({ description: "Mã board", example: "sr-30eda01e4630" })
  deviceId!: string;

  @ApiProperty({ format: "uuid", description: "Mã bản phát hành VISION", example: RELEASE_ID_EXAMPLE })
  releaseId!: string;

  @ApiProperty({ description: "Phiên bản ảnh thị giác của bản", example: "vis-63ed1ea4" })
  version!: string;

  @ApiProperty({
    enum: VisionSwitchStep,
    enumName: "VisionSwitchStep",
    description:
      "SET: chờ board dùng bộ có vật mới, hay chờ mời được ảnh khi đổi sang bộ khác; OTA: chờ board chạy model mới; " +
      "PRUNE: chờ board dùng bộ sau cùng; DONE; CANCELLED",
    example: "SET",
  })
  step!: VisionSwitchStep;

  @ApiProperty({ type: [PictureView], description: "Vật đã thêm vào từng ảnh; rỗng khi đổi sang bộ khác" })
  picks!: PictureView[];

  @ApiProperty({ type: [PictureView], description: "Vật cũ đã bỏ khỏi từng ảnh; rỗng khi còn board khác cần chúng hay chưa tới bước PRUNE" })
  dropped!: PictureView[];

  @ApiProperty({ type: VisionTargetView, nullable: true, description: "Bộ việc board chuyển sang khi chạy model mới; null khi sửa ảnh của bộ đang dùng" })
  target!: VisionTargetView | null;

  @ApiProperty({ description: "Lúc bấm", example: "2026-12-19T09:00:00.000Z" })
  createdAt!: string;

  @ApiProperty({ description: "Lúc đổi bước gần nhất", example: "2026-12-19T09:05:00.000Z" })
  updatedAt!: string;
}
