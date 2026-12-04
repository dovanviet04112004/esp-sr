import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsOptional, IsString, MaxLength } from "class-validator";

export const SEARCH_TERM_MAX = 64;

export const HIT_KINDS = ["board", "commandSet", "account"] as const;

export type HitKind = (typeof HIT_KINDS)[number];

const KIND_DOC = {
  enum: HIT_KINDS,
  enumName: "SearchHitKind",
  example: "board",
  description: "Danh sách kết quả thuộc về: board, commandSet (bộ lệnh, chỉ ADMIN và ENGINEER), account (tài khoản, chỉ ADMIN)",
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
}

export class SearchHitView {
  @ApiProperty(KIND_DOC)
  kind!: string;

  @ApiProperty({ example: "sr-30eda01e4630", description: "Mã của bản ghi trong loại của nó" })
  id!: string;

  @ApiProperty({ example: "Phòng khách", description: "Tên của board, bộ lệnh hay tài khoản; board chưa đặt tên thì là mã của nó" })
  title!: string;

  @ApiProperty({ example: "sr-30eda01e4630 · Anh Ba", description: "Mã, chủ, email hay số điện thoại; không có câu chữ theo ngôn ngữ" })
  detail!: string;

  @ApiProperty({ example: "/devices/sr-30eda01e4630", description: "Đường dẫn trong web mở đúng bản ghi ấy, ở trang vai người gọi mở được" })
  href!: string;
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
