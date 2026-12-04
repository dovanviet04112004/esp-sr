import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsInt, IsOptional, Max, Min } from "class-validator";

// The longest window the board page asks for: a week of reports every 10 s.
export const SERIES_HOURS_MAX = 168;
const AT_EXAMPLE = "2026-12-05T03:10:00.000Z";

export class SensorSeriesDto {
  @ApiPropertyOptional({ minimum: 1, maximum: SERIES_HOURS_MAX, default: 24, description: "Bao nhiêu giờ gần nhất", example: 24 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(SERIES_HOURS_MAX)
  hours: number = 24;
}

export class SensorPointView {
  @ApiProperty({ format: "date-time", description: "Đầu khoảng, giờ UTC", example: AT_EXAMPLE })
  at!: string;

  @ApiPropertyOptional({ nullable: true, description: "Nhiệt độ trung bình của IMU trong khoảng, °C", example: 31.4 })
  tempC!: number | null;

  @ApiPropertyOptional({ nullable: true, description: "Số lần hồng ngoại bắt được trong khoảng", example: 3 })
  irHits!: number | null;

  @ApiPropertyOptional({ nullable: true, description: "Phần thời gian hồng ngoại thấy có người trong khoảng, 0 tới 1", example: 0.25 })
  irActive!: number | null;

  @ApiProperty({ type: [Number], description: "Trung bình bốn kênh ADC trong khoảng, mV; null khi kênh không có số", example: [1650, 0, 0, 0] })
  adcMv!: (number | null)[];

  @ApiPropertyOptional({ nullable: true, description: "Số vệ tinh GPS dùng được nhiều nhất trong khoảng", example: 9 })
  satellites!: number | null;

  @ApiPropertyOptional({ nullable: true, description: "Anten GPS hở ít nhất một lần trong khoảng", example: false })
  antennaOpen!: boolean | null;
}

export class SensorPlaceView {
  @ApiProperty({ format: "date-time", description: "Lúc có vị trí, giờ UTC", example: AT_EXAMPLE })
  at!: string;

  @ApiProperty({ description: "Vĩ độ, độ", example: 20.973785 })
  lat!: number;

  @ApiProperty({ description: "Kinh độ, độ", example: 105.842067 })
  lon!: number;
}

export class SensorShotView {
  @ApiProperty({ format: "uuid", description: "Mã lần chụp", example: "5e7a9c1e-3f5b-4d7f-9a1c-3e5f7a9c1e3f" })
  id!: string;

  @ApiProperty({ format: "date-time", description: "Giờ chụp, hay giờ nhận khi board chưa có giờ", example: AT_EXAMPLE })
  at!: string;

  @ApiProperty({ description: "Vĩ độ lúc chụp, độ", example: 20.973785 })
  lat!: number;

  @ApiProperty({ description: "Kinh độ lúc chụp, độ", example: 105.842067 })
  lon!: number;
}

export class SensorSeriesView {
  @ApiProperty({ format: "date-time", description: "Đầu cửa sổ, giờ UTC", example: AT_EXAMPLE })
  from!: string;

  @ApiProperty({ format: "date-time", description: "Cuối cửa sổ, giờ UTC", example: AT_EXAMPLE })
  to!: string;

  @ApiProperty({ description: "Độ dài một khoảng, giây: cửa sổ chia ra khoảng 288 điểm, không ngắn hơn nhịp báo của board", example: 300 })
  bucketS!: number;

  @ApiProperty({ type: [SensorPointView], description: "Các khoảng có số đo, theo thời gian; khoảng không có tin thì vắng" })
  points!: SensorPointView[];

  @ApiProperty({ type: [SensorPlaceView], description: "Vị trí đầu tiên có GPS bắt được của mỗi khoảng, theo thời gian" })
  track!: SensorPlaceView[];

  @ApiProperty({ type: [SensorShotView], description: "Các lần chụp có vị trí trong cửa sổ, theo thời gian, nhiều nhất 200" })
  shots!: SensorShotView[];
}
