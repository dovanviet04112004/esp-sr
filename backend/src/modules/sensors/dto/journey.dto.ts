import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsInt, IsOptional, Max, Min } from "class-validator";

// The longest window the board page asks for: two days of points every few seconds stay a few tens of thousands.
export const JOURNEY_HOURS_MAX = 48;
export const LEG_KINDS = ["STOP", "WALK", "RUN", "RIDE", "MOVE"] as const;
export type LegKind = (typeof LEG_KINDS)[number];
const AT_EXAMPLE = "2026-12-09T03:10:00.000Z";

export class JourneyQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: JOURNEY_HOURS_MAX, default: 24, description: "Bao nhiêu giờ gần nhất", example: 24 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(JOURNEY_HOURS_MAX)
  hours: number = 24;
}

export class JourneyLegView {
  @ApiProperty({
    enum: LEG_KINDS,
    description: "Loại chặng: STOP đứng, WALK đi bộ, RUN chạy, RIDE đi xe, MOVE di chuyển không bước (bế mũ, đẩy xe, hay chỉ GPS)",
    example: "WALK",
  })
  kind!: LegKind;

  @ApiProperty({ format: "date-time", description: "Lúc chặng bắt đầu, giờ UTC", example: AT_EXAMPLE })
  from!: string;

  @ApiProperty({ format: "date-time", description: "Lúc chặng hết, giờ UTC: lúc chặng kế bắt đầu, hay điểm cuối của chặng", example: AT_EXAMPLE })
  to!: string;

  @ApiProperty({ description: "Thời lượng, giây", example: 540 })
  seconds!: number;

  @ApiProperty({ description: "Quãng đường nối các điểm của chặng, mét; chặng đứng là 0", example: 620 })
  metres!: number;

  @ApiProperty({ description: "Số lần chụp của board trong chặng", example: 2 })
  captures!: number;

  @ApiProperty({ description: "Vĩ độ × 1e7 của chỗ đứng, hay điểm cuối của chặng đi", example: 209737557 })
  latE7!: number;

  @ApiProperty({ description: "Kinh độ × 1e7 của chỗ đứng, hay điểm cuối của chặng đi", example: 1058419810 })
  lonE7!: number;

  @ApiPropertyOptional({ nullable: true, description: "Bán kính 68 % sai số của chỗ đứng, dm; chỉ có ở chặng đứng", example: 24 })
  accuracyDm!: number | null;

  @ApiProperty({
    description: "Link Google Maps: chỗ đứng, hay đường đi qua tối đa nav.track.link_points điểm của chặng; người xem bấm mới mở",
    example: "https://www.google.com/maps/search/?api=1&query=20.9737557%2C105.841981",
  })
  link!: string;
}

export class JourneyView {
  @ApiProperty({ format: "date-time", description: "Đầu cửa sổ, giờ UTC", example: AT_EXAMPLE })
  from!: string;

  @ApiProperty({ format: "date-time", description: "Cuối cửa sổ, giờ UTC", example: AT_EXAMPLE })
  to!: string;

  @ApiProperty({ description: "Số điểm vết trong cửa sổ", example: 412 })
  points!: number;

  @ApiProperty({ type: [JourneyLegView], description: "Các chặng, mới nhất trước" })
  legs!: JourneyLegView[];
}
