import { ApiProperty } from "@nestjs/swagger";
import { Role } from "@prisma/client";
import { IsEmail, IsString, MaxLength, MinLength } from "class-validator";

export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 128;

export class LoginDto {
  @ApiProperty({ description: "Email của tài khoản, không phân biệt hoa thường", example: "kysu@example.com" })
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @ApiProperty({ description: "Mật khẩu", example: "mot-mat-khau-dai" })
  @IsString()
  @MinLength(1)
  @MaxLength(PASSWORD_MAX)
  password!: string;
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

  @ApiProperty({ description: "Email đăng nhập", example: "kysu@example.com" })
  email!: string;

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
