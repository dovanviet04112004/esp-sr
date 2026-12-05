import { ApiProperty } from "@nestjs/swagger";
import { Matches } from "class-validator";

import { OffsetPageDto } from "../../../common/dto/pagination.dto.js";

// A package's name is its folder under interim/detect/ on every training machine (KEHOACH 10.9).
export const PACKAGE_NAME = /^[a-z0-9_]{2,40}$/;
const ID_EXAMPLE = "5d2c9e1a-7b3f-4c8d-9e0f-1a2b3c4d5e6f";

export class UploadPackageDto {
  @ApiProperty({ description: "Tên gói: chữ thường, số và gạch dưới, 2 tới 40 ký tự, không trùng; là thư mục dưới interim/detect/", example: "vuon_nha_yolo26n" })
  @Matches(PACKAGE_NAME)
  name!: string;
}

export class ListPackagesDto extends OffsetPageDto {}

export class PackageImagesView {
  @ApiProperty({ description: "Ảnh của tập train", example: 1024 })
  train!: number;

  @ApiProperty({ description: "Ảnh của tập val", example: 2500 })
  val!: number;

  @ApiProperty({ description: "Ảnh của tập test; 0 khi gói không có", example: 2500 })
  test!: number;
}

export class PackageView {
  @ApiProperty({ format: "uuid", description: "Mã gói", example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ description: "Tên gói, thư mục dưới interim/detect/", example: "vuon_nha_yolo26n" })
  name!: string;

  @ApiProperty({ description: "sha256 của tệp zip", example: "9f2c6a1e0b7d4c3a8e5f1b2d6c9a0e3f7b4d8c1a5e2f6b9d0c3a7e4f8b1d5c2a" })
  sha256!: string;

  @ApiProperty({ description: "Cỡ tệp zip, byte", example: 1_002_438_656 })
  sizeBytes!: number;

  @ApiProperty({ description: "Tổng cỡ các tệp khi giải, byte", example: 1_002_970_112 })
  unpackedBytes!: number;

  @ApiProperty({ type: [String], description: "Tên lớp theo thứ tự của data.yaml, chỉ số là mã lớp của model", example: ["person", "bicycle"] })
  classes!: string[];

  @ApiProperty({ type: PackageImagesView, description: "Số ảnh mỗi tập" })
  images!: PackageImagesView;

  @ApiProperty({ nullable: true, description: "Người tải lên; trống khi tài khoản đã xoá", example: "Quản trị" })
  createdBy!: string | null;

  @ApiProperty({ format: "date-time", description: "Lúc tải lên, giờ UTC", example: "2026-12-05T13:20:00.000Z" })
  createdAt!: string;
}

export class PackagePageView {
  @ApiProperty({ type: [PackageView], description: "Các gói của trang, mới tải trước" })
  rows!: PackageView[];

  @ApiProperty({ description: "Số gói", example: 2 })
  total!: number;
}
