import { ApiProperty } from "@nestjs/swagger";
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsUUID } from "class-validator";

import { BATCH_MAX } from "../../../common/dto/batch.dto.js";

const CAPTURE_EXAMPLE = "0b8f1c3e-7d2a-4f6b-9a1e-3c5d7e9f1a2b";

export class AssignCapturesDto {
  @ApiProperty({ type: [String], description: "Mã các lần chụp, tối đa 500", example: [CAPTURE_EXAMPLE] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BATCH_MAX)
  @ArrayUnique()
  @IsUUID("all", { each: true })
  captureIds!: string[];

  @ApiProperty({ format: "uuid", description: "Loại việc gắn vào (GET /activities/options)", example: "5d2c7b1a-3e4f-4a6b-8c9d-1e2f3a4b5c6d" })
  @IsUUID()
  activityId!: string;
}

export class UpdateEntryDto {
  @ApiProperty({ format: "uuid", description: "Loại việc đúng của lượt này", example: "5d2c7b1a-3e4f-4a6b-8c9d-1e2f3a4b5c6d" })
  @IsUUID()
  activityId!: string;
}

export class UnassignCapturesDto {
  @ApiProperty({ type: [String], description: "Mã các lần chụp cần bỏ gắn, tối đa 500", example: [CAPTURE_EXAMPLE] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BATCH_MAX)
  @ArrayUnique()
  @IsUUID("all", { each: true })
  captureIds!: string[];
}

export class AssignedView {
  @ApiProperty({ description: "Số lần chụp đã gắn", example: 3 })
  captures!: number;

  @ApiProperty({ description: "Số lần chụp bỏ qua: ngoài phạm vi, đã mất, hay thuộc lượt board dẫn", example: 0 })
  skipped!: number;
}

export class UnassignedView {
  @ApiProperty({ description: "Số lần chụp đã bỏ gắn", example: 1 })
  captures!: number;

  @ApiProperty({ description: "Số lần chụp bỏ qua: ngoài phạm vi, chưa gắn, hay thuộc lượt board dẫn", example: 0 })
  skipped!: number;
}

export class CorrectedView {
  @ApiProperty({ format: "uuid", description: "Mã lượt làm việc", example: "7c9e6679-7425-40de-944b-e07fc1f90ae7" })
  id!: string;

  @ApiProperty({ description: "Tên việc sau khi đổi", example: "Phun thuốc" })
  name!: string;
}
