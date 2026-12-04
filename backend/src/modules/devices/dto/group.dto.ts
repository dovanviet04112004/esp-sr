import { ApiProperty } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsOptional, IsString, Matches, MaxLength } from "class-validator";

import { BATCH_MAX } from "./device.dto.js";

const NAME_MAX = 60;
const DEVICE_ID = /^[A-Za-z0-9_-]{4,32}$/;
const ID_EXAMPLE = "2c4e6a8b-0d1f-4a3c-8e5b-7d9f1b3c5e7a";

const squeezed = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim().replace(/\s+/g, " ") : value);

export class CreateGroupDto {
  @ApiProperty({ maxLength: NAME_MAX, description: "Tên nhóm, không trùng; chỗ đặt các board nằm trong tên", example: "Kho phía sau" })
  @Transform(squeezed)
  @IsString()
  @Matches(/\S/, { message: "name holds a word" })
  @MaxLength(NAME_MAX)
  name!: string;

  @ApiProperty({ type: [String], required: false, description: `Các board đưa vào nhóm ngay, tối đa ${BATCH_MAX}`, example: ["sr-30eda01e4630"] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(BATCH_MAX)
  @Matches(DEVICE_ID, { each: true })
  deviceIds?: string[];
}

export class RenameGroupDto {
  @ApiProperty({ maxLength: NAME_MAX, description: "Tên mới, không trùng", example: "Kho phía trước" })
  @Transform(squeezed)
  @IsString()
  @Matches(/\S/, { message: "name holds a word" })
  @MaxLength(NAME_MAX)
  name!: string;
}

export class GroupMembersDto {
  @ApiProperty({ type: [String], description: `Các board, tối đa ${BATCH_MAX} một lô`, example: ["sr-30eda01e4630"] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BATCH_MAX)
  @Matches(DEVICE_ID, { each: true })
  deviceIds!: string[];
}

export class GroupView {
  @ApiProperty({ format: "uuid", description: "Mã nhóm", example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ description: "Tên nhóm", example: "Kho phía sau" })
  name!: string;

  @ApiProperty({ description: "Số board trong nhóm", example: 4 })
  boards!: number;

  @ApiProperty({ description: "Số luật nhắc lấy nhóm làm phạm vi; còn luật thì không xoá được", example: 1 })
  rules!: number;
}

export class GroupMembersView {
  @ApiProperty({ type: GroupView, description: "Nhóm sau khi đổi" })
  group!: GroupView;

  @ApiProperty({ description: "Số board vừa thêm hay vừa bỏ; board đã ở trong, hay không có, không tính", example: 3 })
  changed!: number;
}
