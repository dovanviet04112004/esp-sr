import { ApiProperty } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsString, Matches, MaxLength } from "class-validator";

// The bounds of contracts/schema/enrol_text.schema.json.
const PASSAGES_MAX = 3;
const PASSAGE_CHARS_MAX = 400;

const EXAMPLE = "Sáng nay trời trong xanh, gió nhẹ thổi qua cánh đồng lúa đang trổ bông.";
const squeezed = ({ value }: { value: unknown }) =>
  Array.isArray(value) ? value.map((one) => (typeof one === "string" ? one.trim().replace(/\s+/g, " ") : one)) : value;

export class PassageView {
  @ApiProperty({ description: "Mã câu của đoạn", example: "4b1c2d3e-5f60-4718-9a2b-3c4d5e6f7a8b" })
  id!: string;

  @ApiProperty({ description: "Chữ của đoạn, như trang của board hiện cho người đọc", example: EXAMPLE })
  text!: string;
}

export class PassagesView {
  @ApiProperty({ type: [PassageView], description: "Các đoạn đang dùng, theo thứ tự đọc" })
  rows!: PassageView[];

  @ApiProperty({ type: String, nullable: true, description: "Lúc các đoạn đổi lần cuối; null khi chưa có đoạn nào", example: "2026-12-18T05:00:00.000Z" })
  updatedAt!: string | null;
}

export class SetPassagesDto {
  @ApiProperty({
    type: [String],
    minItems: 1,
    maxItems: PASSAGES_MAX,
    description: "Các đoạn người dùng đọc khi đăng ký giọng, theo thứ tự đọc; mỗi đoạn tới 400 ký tự, đọc xong trong một lần thu",
    example: [EXAMPLE],
  })
  @Transform(squeezed)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(PASSAGES_MAX)
  @IsString({ each: true })
  @Matches(/\S/, { each: true, message: "each passage holds a word" })
  @MaxLength(PASSAGE_CHARS_MAX, { each: true })
  texts!: string[];
}
