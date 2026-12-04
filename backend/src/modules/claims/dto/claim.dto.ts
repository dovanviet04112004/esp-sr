import { ApiProperty, ApiPropertyOptional, IntersectionType, OmitType } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import { IsString, Matches, MaxLength, MinLength } from "class-validator";

import { PHONE } from "../../auth/auth.types.js";
import { asPhone, MeView, PASSWORD_MAX, PASSWORD_MIN } from "../../auth/dto/auth.dto.js";
import { ContactDto } from "../../users/dto/user.dto.js";
import { DEVICE_ID } from "../../devices/dto/device.dto.js";

// 32 random bytes as base64url: the only shape a claim code has (KEHOACH 10.14).
const CODE = /^[A-Za-z0-9_-]{43}$/;
const NAME_MAX = 80;
const CODE_DOC = { description: "Mã trong link nhận máy, đúng như link mang", example: "q1Yx0mJc8s3vT5nZ2bK7pR4wL9dF6hG0aU1eI3oS5tA" } as const;

export class ClaimCodeDto {
  @ApiProperty(CODE_DOC)
  @Matches(CODE)
  code!: string;
}

export class ClaimSignUpDto extends IntersectionType(ClaimCodeDto, OmitType(ContactDto, ["phone"] as const)) {
  @ApiProperty({ maxLength: NAME_MAX, description: "Tên hiển thị", example: "Anh Ba" })
  @IsString()
  @MinLength(1)
  @MaxLength(NAME_MAX)
  name!: string;

  @ApiProperty({ description: "Số điện thoại, bắt buộc, cũng là tên đăng nhập; viết +84 hay 0, dấu cách và dấu chấm được bỏ", example: "0912 345 678" })
  @Transform(asPhone)
  @Matches(PHONE)
  phone!: string;

  @ApiProperty({ minLength: PASSWORD_MIN, maxLength: PASSWORD_MAX, description: "Mật khẩu của tài khoản mới", example: "mot-mat-khau-kha-dai" })
  @IsString()
  @MinLength(PASSWORD_MIN)
  @MaxLength(PASSWORD_MAX)
  password!: string;
}

export class ClaimLinkDto {
  @ApiProperty({ description: "Mã board chưa có chủ cần tạo link nhận máy", example: "sr-30eda01e4630" })
  @Matches(DEVICE_ID)
  deviceId!: string;
}

export class ClaimView {
  @ApiProperty({ description: "Mã board mà link này trao", example: "sr-30eda01e4630" })
  deviceId!: string;

  @ApiPropertyOptional({ nullable: true, description: "Tên board, nếu đã đặt", example: "Phòng khách" })
  name!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Chip của board", example: "esp32s3" })
  chip!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Loại board", example: "C" })
  board!: string | null;
}

export class ClaimLinkView {
  @ApiProperty({ description: "Link nhận máy dùng một lần, gửi cho người nhận board", example: "http://192.168.40.111:8080/claim?code=q1Yx0mJc8s3vT5nZ2bK7pR4wL9dF6hG0aU1eI3oS5tA" })
  url!: string;

  @ApiProperty({ format: "date-time", description: "Lúc link hết hạn, giờ UTC", example: "2026-12-07T09:15:42.120Z" })
  expiresAt!: string;
}

export class ClaimedView {
  @ApiProperty({ description: "Mã board vừa về tài khoản", example: "sr-30eda01e4630" })
  deviceId!: string;
}

export class ClaimSessionView extends ClaimedView {
  @ApiProperty({ description: "Access token của tài khoản vừa tạo; cookie làm mới đã đặt", example: "eyJhbGciOiJIUzI1NiJ9.e30.x" })
  accessToken!: string;

  @ApiProperty({ type: MeView, description: "Tài khoản vừa tạo" })
  user!: MeView;
}
