import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsString, IsUUID, Matches, MaxLength } from "class-validator";

const REASON_MAX = 200;
const CLAIM_EXAMPLE = "7d1a5c3e-2f2b-4c6e-9b1e-0f4c2a9d8e11";

export const VOICE_STANDINGS = ["QUEUED", "MAKING", "READY", "FAILED"] as const;

export class VoiceJobView {
  @ApiProperty({ format: "uuid", description: "Mã câu", example: "0b8f1c3e-7d2a-4f6b-9a1e-3c5d7e9f1a2b" })
  id!: string;

  @ApiProperty({ description: "Câu phải đọc, NFC, đủ dấu câu, đúng như board sẽ phát", example: "Ảnh tối quá, mời chụp lại." })
  text!: string;

  @ApiProperty({ format: "uuid", description: "Mã lần nhận việc: nộp hay báo hỏng phải kèm nó", example: CLAIM_EXAMPLE })
  claimId!: string;

  @ApiProperty({ description: "Số lần người ta đã bảo đọc lại: mỗi lần dùng các seed chưa lần nào dùng", example: 0 })
  round!: number;
}

export class VoiceClaimDto {
  @ApiProperty({ format: "uuid", description: "Mã lấy từ POST /voices/claim", example: CLAIM_EXAMPLE })
  @IsUUID()
  claimId!: string;
}

export class VoiceFailedDto extends VoiceClaimDto {
  @ApiProperty({ maxLength: REASON_MAX, description: "Vì sao không bản nào dùng được, hiện cho người sửa câu", example: "nghe ra: ảnh tốt quá mời chụp lại" })
  @IsString()
  @MaxLength(REASON_MAX)
  reason!: string;
}

export class VoiceMediaDto {
  @ApiProperty({ description: "Hạn của đường, giờ Unix tính bằng giây", example: 1796360400 })
  @Matches(/^\d{1,12}$/)
  exp!: string;

  @ApiProperty({ description: "Chữ ký HMAC của đường và hạn, base64url", example: "Qm9hcmQgQw" })
  @Matches(/^[A-Za-z0-9_-]{1,64}$/)
  sig!: string;
}

export class VoiceStandingView {
  @ApiPropertyOptional({ format: "uuid", nullable: true, description: "Mã câu, để bảo đọc lại; null khi máy chưa nhận câu lần nào", example: "0b8f1c3e-7d2a-4f6b-9a1e-3c5d7e9f1a2b" })
  id!: string | null;

  @ApiProperty({
    enum: VOICE_STANDINGS,
    description:
      "QUEUED: chờ máy đọc giọng; MAKING: máy đang đọc; READY: đã có, board tải được; FAILED: đọc ba lần không lần nào nghe đúng, chờ sửa " +
      "chữ. Câu đang đọc lại vẫn có link của bản cũ",
    example: "READY",
  })
  state!: (typeof VOICE_STANDINGS)[number];

  @ApiPropertyOptional({ nullable: true, description: "Độ dài đoạn giọng, giây; null khi chưa có bản nào", example: 1.92 })
  seconds!: number | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "Đường nghe thử sau gốc của api, mang chữ ký có hạn; null khi chưa có bản nào",
    example: "/voices/0b8f1c3e-7d2a-4f6b-9a1e-3c5d7e9f1a2b/audio?exp=1796360400&sig=Qm9hcmQgQw",
  })
  link!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Lý do không đọc được; chỉ khi FAILED", example: null })
  error!: string | null;
}
