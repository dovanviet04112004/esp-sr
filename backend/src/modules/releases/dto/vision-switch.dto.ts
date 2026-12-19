import { ApiProperty } from "@nestjs/swagger";
import { VisionSwitchStep } from "@prisma/client";
import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsInt, IsString, IsUUID, Matches, MaxLength, Max, Min, ValidateNested } from "class-validator";

import { ACTIVITIES_MAX } from "../../activities/activities.service.js";
import { ACTIONS_MAX, OBJECTS_MAX } from "../../activities/dto/activity.dto.js";

const RELEASE_ID_EXAMPLE = "3c1e9f2a-5b7d-4e8f-a1b2-c3d4e5f6a7b8";
const ACTIVITY_ID_EXAMPLE = "7d2c4b1e-9a3f-4c6d-8e5b-1f2a3b4c5d6e";
const PICKS_MAX = ACTIVITIES_MAX * ACTIONS_MAX;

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
}

export class StartVisionSwitchDto {
  @ApiProperty({ format: "uuid", description: "Mã bản phát hành VISION board sẽ đổi sang", example: RELEASE_ID_EXAMPLE })
  @IsUUID()
  releaseId!: string;

  @ApiProperty({ type: [VisionPickDto], description: "Vật chọn cho từng ảnh mà model mới sẽ để trống vật, mỗi ảnh một dòng" })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(PICKS_MAX)
  @ValidateNested({ each: true })
  @Type(() => VisionPickDto)
  picks!: VisionPickDto[];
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

export class EmptiedPictureView {
  @ApiProperty({ format: "uuid", description: "Mã loại việc", example: ACTIVITY_ID_EXAMPLE })
  activityId!: string;

  @ApiProperty({ description: "Tên loại việc", example: "Bón phân" })
  activityName!: string;

  @ApiProperty({ description: "Thứ tự hành động chụp ảnh trong việc, từ 0", example: 0 })
  position!: number;

  @ApiProperty({ type: [String], description: "Vật ảnh ấy đang đòi, model mới không nhận ra vật nào", example: ["bottle"] })
  objects!: string[];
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
}

export class VisionPickView extends EmptiedPictureView {}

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
    description: "SET: chờ board dùng bộ có vật mới; OTA: chờ board chạy model mới; PRUNE: chờ board dùng bộ đã bỏ vật cũ; DONE; CANCELLED",
    example: "SET",
  })
  step!: VisionSwitchStep;

  @ApiProperty({ type: [VisionPickView], description: "Vật đã thêm vào từng ảnh" })
  picks!: VisionPickView[];

  @ApiProperty({ type: [VisionPickView], description: "Vật cũ đã bỏ khỏi từng ảnh; rỗng khi còn board khác cần chúng hay chưa tới bước PRUNE" })
  dropped!: VisionPickView[];

  @ApiProperty({ description: "Lúc bấm", example: "2026-12-19T09:00:00.000Z" })
  createdAt!: string;

  @ApiProperty({ description: "Lúc đổi bước gần nhất", example: "2026-12-19T09:05:00.000Z" })
  updatedAt!: string;
}
