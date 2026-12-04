import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { CaptureMode } from "@prisma/client";
import { Transform } from "class-transformer";
import { ArrayMaxSize, IsArray, IsOptional, IsString, Matches, MaxLength } from "class-validator";

import { LABEL } from "../../captures/dto/capture.dto.js";

export const SEARCH_TERM_MAX = 64;
const LABELS_MAX = 100;

export const HIT_KINDS = ["board", "commandSet", "account", "job", "trainingRun", "capture"] as const;

export type HitKind = (typeof HIT_KINDS)[number];

const KIND_DOC = {
  enum: HIT_KINDS,
  enumName: "SearchHitKind",
  example: "board",
  description:
    "Danh sách kết quả thuộc về: board, commandSet (bộ lệnh), account (tài khoản, chỉ ADMIN), job, trainingRun (lượt huấn luyện), " +
    "capture (ảnh của board C); bộ lệnh, job và lượt huấn luyện chỉ cho ADMIN và ENGINEER",
} as const;

export class SearchQueryDto {
  @ApiPropertyOptional({
    maxLength: SEARCH_TERM_MAX,
    example: "phong khach",
    description: "Từ hai ký tự; ngắn hơn thì không tìm gì. Không phân biệt dấu và hoa thường; số điện thoại gõ có dấu cách cũng được",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SEARCH_TERM_MAX)
  q?: string;

  @ApiPropertyOptional({
    type: String,
    description:
      "Tên lớp nhận diện, cách nhau bằng dấu phẩy, mà web thấy nhãn tiếng Việt của chúng khớp chữ tìm; ảnh có một trong các lớp ấy " +
      "cũng khớp, vì api không giữ bảng nhãn (KẾ HOẠCH §10.12)",
    example: "person",
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (typeof value === "string" ? value.split(",").filter((one) => one !== "") : value))
  @IsArray()
  @ArrayMaxSize(LABELS_MAX)
  @Matches(LABEL, { each: true })
  labels?: string[];
}

export class SearchHitChainView {
  @ApiProperty({ description: "Tên mô hình trong danh mục của lượt huấn luyện chứa job", example: "wake" })
  chain!: string;

  @ApiProperty({ description: "Thứ tự của job trong lượt huấn luyện, từ 0", example: 1 })
  step!: number;

  @ApiProperty({ description: "Số bước của lượt huấn luyện", example: 4 })
  steps!: number;
}

export class SearchHitCaptureView {
  @ApiProperty({ enum: CaptureMode, enumName: "CaptureMode", description: "PHOTO: ảnh; JOURNAL: mục nhật ký", example: "PHOTO" })
  mode!: CaptureMode;

  @ApiProperty({ type: [String], description: "Các lớp detect thấy trong ảnh, mỗi lớp một lần, điểm cao trước; web đổi sang tiếng Việt", example: ["person", "cup"] })
  labels!: string[];
}

export class SearchHitView {
  @ApiProperty(KIND_DOC)
  kind!: string;

  @ApiProperty({ example: "sr-30eda01e4630", description: "Mã của bản ghi trong loại của nó" })
  id!: string;

  @ApiProperty({
    example: "Phòng khách",
    description:
      "Tên của board, bộ lệnh hay tài khoản, board chưa đặt tên thì là mã của nó; lệnh make của job; " +
      "tên mô hình trong danh mục của lượt huấn luyện, như wake, để web dịch",
  })
  title!: string;

  @ApiProperty({
    example: "sr-30eda01e4630 · Anh Ba",
    description: "Mã, chủ, email, số điện thoại hay tên thư mục run; không có câu chữ theo ngôn ngữ",
  })
  detail!: string;

  @ApiProperty({ example: "/devices/sr-30eda01e4630", description: "Đường dẫn trong web mở đúng bản ghi ấy, ở trang vai người gọi mở được" })
  href!: string;

  @ApiPropertyOptional({ format: "date-time", example: "2026-12-04T09:30:00.000Z", description: "Lúc tạo job hay lượt huấn luyện, lúc chụp của ảnh; loại khác không có" })
  at?: string;

  @ApiPropertyOptional({ type: SearchHitChainView, description: "Job là một bước của lượt huấn luyện thì có; loại khác không có" })
  chain?: SearchHitChainView;

  @ApiPropertyOptional({ type: SearchHitCaptureView, description: "Loại và các lớp của một ảnh; loại khác không có" })
  capture?: SearchHitCaptureView;
}

export class SearchMoreView {
  @ApiProperty(KIND_DOC)
  kind!: string;

  @ApiProperty({ example: "/devices?q=phong", description: "Trang danh sách của loại ấy, mang sẵn chữ tìm" })
  href!: string;
}

export class SearchReplyView {
  @ApiProperty({ type: [SearchHitView], description: "Tối đa năm mỗi loại: khớp ở đầu một từ trước, rồi theo thứ tự của danh sách ấy" })
  hits!: SearchHitView[];

  @ApiProperty({ type: [SearchMoreView], description: "Một dòng cho mỗi loại có hơn năm kết quả, dẫn tới trang danh sách đã lọc" })
  more!: SearchMoreView[];
}
