import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

/** The one shape every error answer takes; `message` is a code the web turns into a sentence (CLAUDE.md 3.1). */
export class ErrorBody {
  @ApiProperty({ description: "Mã trạng thái HTTP, lặp lại để body đã ghi vào nhật ký vẫn còn nó", example: 400 })
  statusCode!: number;

  @ApiProperty({
    description: "Mã lỗi dạng UPPER_SNAKE, không bao giờ là câu chữ; web đổi mã thành câu",
    example: "VALIDATION_FAILED",
  })
  message!: string;

  @ApiPropertyOptional({
    type: [String],
    description: "Các trường của yêu cầu bị sai; chỉ có khi message là VALIDATION_FAILED",
    example: ["phrase", "styles.2"],
  })
  fields?: string[];

  @ApiPropertyOptional({
    description: "Chữ máy nghe được ở bản nộp; chỉ có khi message là VOICE_MISHEARD",
    example: "mời chụp lại ảnh",
  })
  heard?: string;

  @ApiProperty({ description: "Đường dẫn của yêu cầu bị lỗi, không kèm query", example: "/api/health" })
  path!: string;

  @ApiProperty({ format: "date-time", description: "Lúc máy chủ trả lời, giờ UTC", example: "2026-12-03T03:15:42.120Z" })
  ts!: string;
}
