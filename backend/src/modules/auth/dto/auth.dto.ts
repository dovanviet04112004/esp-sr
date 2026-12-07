import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Role } from "@prisma/client";
import type { TransformFnParams } from "class-transformer";
import { IsOptional, IsString, MaxLength, MinLength } from "class-validator";

import { normalPhone } from "../auth.types.js";

export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 128;
export const EMAIL_MAX = 254;
export const ADDRESS_LINE_MAX = 255;
const PUSH_ENDPOINT_MAX = 512;
// Catalogue codes of the two-tier list in contracts/places_vn.json (KEHOACH 10.5).
export const PROVINCE_CODE = /^[0-9]{2}$/;
export const WARD_CODE = /^[0-9]{5}$/;

/** An emptied form field means none: "" and blanks arrive as null. */
export function blankAsNull({ value }: TransformFnParams): unknown {
  return typeof value === "string" ? value.trim() || null : value;
}

/** A typed phone in its stored spelling, so PHONE checks what will be kept. */
export function asPhone({ value }: TransformFnParams): unknown {
  return typeof value === "string" ? normalPhone(value) || null : value;
}

export class LoginDto {
  @ApiProperty({
    description: "Email hay số điện thoại của tài khoản; email không phân biệt hoa thường, số viết +84 hay 0, có dấu cách cũng được",
    example: "0912 345 678",
  })
  @IsString()
  @MinLength(3)
  @MaxLength(EMAIL_MAX)
  login!: string;

  @ApiProperty({ description: "Mật khẩu", example: "mot-mat-khau-dai" })
  @IsString()
  @MinLength(1)
  @MaxLength(PASSWORD_MAX)
  password!: string;
}

export class LogoutDto {
  @ApiPropertyOptional({
    maxLength: PUSH_ENDPOINT_MAX,
    description: "Endpoint đẩy của trình duyệt này khi nó đang nhận thông báo đẩy: đăng ký ấy của chính người gọi gỡ cùng lúc đăng xuất",
    example: "https://fcm.googleapis.com/fcm/send/dXJsOmV4YW1wbGU6c3Vic2NyaXB0aW9u",
  })
  @IsOptional()
  @IsString()
  @MaxLength(PUSH_ENDPOINT_MAX)
  pushEndpoint?: string;
}

export class ChangePasswordDto {
  @ApiProperty({ description: "Mật khẩu đang dùng", example: "mat-khau-cu-dai" })
  @IsString()
  @MinLength(1)
  @MaxLength(PASSWORD_MAX)
  current!: string;

  @ApiProperty({ minLength: PASSWORD_MIN, maxLength: PASSWORD_MAX, description: "Mật khẩu mới", example: "mat-khau-moi-dai" })
  @IsString()
  @MinLength(PASSWORD_MIN)
  @MaxLength(PASSWORD_MAX)
  next!: string;
}

export class MeView {
  @ApiProperty({ format: "uuid", description: "Mã tài khoản", example: "5f0c2a7e-1d2b-4c3a-9e8f-1a2b3c4d5e6f" })
  id!: string;

  @ApiPropertyOptional({ nullable: true, description: "Email đăng nhập, nếu có", example: "kysu@example.com" })
  email!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Số điện thoại, cũng đăng nhập được; USER luôn có", example: "0912345678" })
  phone!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Mã tỉnh, thành phố theo danh mục hành chính, nếu có địa chỉ", example: "82" })
  provinceCode!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Mã phường, xã thuộc tỉnh ấy, nếu có địa chỉ", example: "28468" })
  wardCode!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Số nhà, đường, thôn, ấp", example: "Ấp 3" })
  addressLine!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Địa chỉ đầy đủ gọi tên từ hai mã, để hiện", example: "Ấp 3, Xã Tân Phú, Tỉnh Đồng Tháp" })
  address!: string | null;

  @ApiProperty({ description: "Tên hiển thị", example: "Kỹ sư Một" })
  name!: string;

  @ApiProperty({ enum: Role, enumName: "Role", description: "Vai: quyết định route nào mở (KẾ HOẠCH §10.4)", example: "ENGINEER" })
  role!: Role;
}

export class SessionView {
  @ApiProperty({ description: "Access token, gửi lại trong header Authorization: Bearer; chỉ giữ trong bộ nhớ", example: "eyJhbGciOiJIUzI1NiJ9.x.y" })
  accessToken!: string;

  @ApiProperty({ type: MeView, description: "Tài khoản vừa đăng nhập" })
  user!: MeView;
}

export class DocsPassView {
  @ApiProperty({ description: "Vé dùng một lần: mở /api/docs?pass=<vé> trong trình duyệt", example: "q8Zt1N0x2cVv4pL9" })
  pass!: string;

  @ApiProperty({ description: "Số giây vé còn dùng được", example: 60 })
  expiresInSeconds!: number;
}
