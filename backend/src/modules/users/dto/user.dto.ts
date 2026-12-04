import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Role } from "@prisma/client";
import { Transform } from "class-transformer";
import { IsBoolean, IsEmail, IsEnum, IsIn, IsOptional, IsString, Matches, MaxLength, MinLength } from "class-validator";

import { OffsetPageDto } from "../../../common/dto/pagination.dto.js";
import { PHONE } from "../../auth/auth.types.js";
import { ADDRESS_LINE_MAX, asPhone, blankAsNull, EMAIL_MAX, PASSWORD_MAX, PASSWORD_MIN, PROVINCE_CODE, WARD_CODE } from "../../auth/dto/auth.dto.js";

const NAME_MAX = 80;
const SEARCH_MAX = 64;
// Whether an account can sign in: the two choices of the list's state filter.
export const USER_STATES = ["active", "locked"] as const;
export type UserState = (typeof USER_STATES)[number];

/** Phone, email and address as every account form takes them; null or "" clears a field (KEHOACH 10.5). */
export class ContactDto {
  @ApiPropertyOptional({
    nullable: true,
    maxLength: EMAIL_MAX,
    description: "Email đăng nhập, lưu chữ thường; không bắt buộc khi có số điện thoại",
    example: "kysu@example.com",
  })
  @Transform(blankAsNull)
  @IsOptional()
  @IsEmail()
  @MaxLength(EMAIL_MAX)
  email?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "Số điện thoại, cũng đăng nhập được; USER bắt buộc có. Viết +84 hay 0, dấu cách và dấu chấm được bỏ",
    example: "0912 345 678",
  })
  @Transform(asPhone)
  @IsOptional()
  @Matches(PHONE)
  phone?: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Mã tỉnh, thành phố theo danh mục hành chính; có địa chỉ thì bắt buộc", example: "82" })
  @Transform(blankAsNull)
  @IsOptional()
  @Matches(PROVINCE_CODE)
  provinceCode?: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Mã phường, xã thuộc đúng tỉnh ấy; có địa chỉ thì bắt buộc", example: "28468" })
  @Transform(blankAsNull)
  @IsOptional()
  @Matches(WARD_CODE)
  wardCode?: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: ADDRESS_LINE_MAX, description: "Số nhà, đường, thôn, ấp; chỉ đi kèm hai mã trên", example: "Ấp 3" })
  @Transform(blankAsNull)
  @IsOptional()
  @IsString()
  @MaxLength(ADDRESS_LINE_MAX)
  addressLine?: string | null;
}

export class CreateUserDto extends ContactDto {
  @ApiProperty({ maxLength: NAME_MAX, description: "Tên hiển thị", example: "Kỹ sư Một" })
  @IsString()
  @MinLength(1)
  @MaxLength(NAME_MAX)
  name!: string;

  @ApiProperty({ enum: Role, enumName: "Role", description: "Vai (KẾ HOẠCH §10.4)", example: "ENGINEER" })
  @IsEnum(Role)
  role!: Role;

  @ApiProperty({ minLength: PASSWORD_MIN, maxLength: PASSWORD_MAX, description: "Mật khẩu đầu tiên, người ấy tự đổi sau", example: "mat-khau-dau-tien" })
  @IsString()
  @MinLength(PASSWORD_MIN)
  @MaxLength(PASSWORD_MAX)
  password!: string;
}

/** One's own name and contact; null clears a field the rules let go (KEHOACH 10.5). */
export class UpdateOwnDto extends ContactDto {
  @ApiPropertyOptional({ maxLength: NAME_MAX, description: "Tên hiển thị mới", example: "Kỹ sư Hai" })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(NAME_MAX)
  name?: string;
}

export class UpdateUserDto extends UpdateOwnDto {
  @ApiPropertyOptional({ enum: Role, enumName: "Role", description: "Vai mới; đổi vai thì mọi phiên của người ấy đóng ngay", example: "ADMIN" })
  @IsOptional()
  @IsEnum(Role)
  role?: Role;

  @ApiPropertyOptional({ description: "false khoá tài khoản và đóng ngay mọi phiên; true mở lại", example: false })
  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class SetPasswordDto {
  @ApiProperty({ minLength: PASSWORD_MIN, maxLength: PASSWORD_MAX, description: "Mật khẩu mới; mọi phiên của người ấy đóng ngay", example: "mat-khau-moi-dai" })
  @IsString()
  @MinLength(PASSWORD_MIN)
  @MaxLength(PASSWORD_MAX)
  password!: string;
}

export class UserView {
  @ApiProperty({ format: "uuid", description: "Mã tài khoản", example: "5f0c2a7e-1d2b-4c3a-9e8f-1a2b3c4d5e6f" })
  id!: string;

  @ApiPropertyOptional({ nullable: true, description: "Email đăng nhập, nếu có", example: "kysu@example.com" })
  email!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Số điện thoại, cũng đăng nhập được; USER luôn có", example: "0912345678" })
  phone!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Mã tỉnh, thành phố, nếu có địa chỉ", example: "82" })
  provinceCode!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Mã phường, xã, nếu có địa chỉ", example: "28468" })
  wardCode!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Số nhà, đường, thôn, ấp", example: "Ấp 3" })
  addressLine!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Địa chỉ đầy đủ gọi tên từ hai mã, để hiện", example: "Ấp 3, Xã Tân Phú, Tỉnh Đồng Tháp" })
  address!: string | null;

  @ApiProperty({ description: "Tên hiển thị", example: "Kỹ sư Một" })
  name!: string;

  @ApiProperty({ enum: Role, enumName: "Role", description: "Vai của tài khoản", example: "ENGINEER" })
  role!: Role;

  @ApiProperty({ description: "false khi tài khoản đã khoá", example: true })
  active!: boolean;

  @ApiProperty({ format: "date-time", description: "Lúc tạo, giờ UTC", example: "2026-12-03T09:15:42.120Z" })
  createdAt!: string;

  @ApiProperty({ description: "Số board tài khoản này là chủ", example: 2 })
  deviceCount!: number;
}

export class ListUsersDto extends OffsetPageDto {
  @ApiPropertyOptional({
    maxLength: SEARCH_MAX,
    description: "Tìm trong tên, email và số điện thoại; tên không phân biệt dấu và hoa thường, số gõ có dấu cách cũng được",
    example: "ky su",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SEARCH_MAX)
  search?: string;

  @ApiPropertyOptional({ enum: Role, enumName: "Role", description: "Chỉ tài khoản mang vai này", example: "USER" })
  @IsOptional()
  @IsEnum(Role)
  role?: Role;

  @ApiPropertyOptional({ enum: USER_STATES, description: "active: đang mở; locked: đã khoá", example: "active" })
  @IsOptional()
  @IsIn(USER_STATES)
  state?: UserState;
}

export class UserPageView {
  @ApiProperty({ type: [UserView], description: "Các tài khoản của trang này, tài khoản đang mở trước" })
  rows!: UserView[];

  @ApiProperty({ description: "Số tài khoản khớp bộ lọc, dừng ở trần đếm", example: 12 })
  total!: number;

  @ApiProperty({ description: "false khi số đếm đã chạm trần", example: true })
  totalIsExact!: boolean;
}

export class UserCountsView {
  @ApiProperty({ description: "Mọi tài khoản", example: 12 })
  all!: number;

  @ApiProperty({ description: "Số tài khoản vai ADMIN", example: 1 })
  ADMIN!: number;

  @ApiProperty({ description: "Số tài khoản vai ENGINEER", example: 3 })
  ENGINEER!: number;

  @ApiProperty({ description: "Số tài khoản vai USER", example: 8 })
  USER!: number;

  @ApiProperty({ description: "Số tài khoản đang mở", example: 11 })
  active!: number;

  @ApiProperty({ description: "Số tài khoản đã khoá", example: 1 })
  locked!: number;
}
