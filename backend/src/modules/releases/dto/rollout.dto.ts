import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { ReleaseKind } from "@prisma/client";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsEnum, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength } from "class-validator";

import { OffsetPageDto } from "../../../common/dto/pagination.dto.js";
import { BATCH_MAX, BOARD, CHIPS, DEVICE_ID } from "../../devices/dto/device.dto.js";

const SEARCH_MAX = 64;
const RELEASE_ID_EXAMPLE = "3c1e9f2a-5b7d-4e8f-a1b2-c3d4e5f6a7b8";
const DEVICE_EXAMPLE = "sr-30eda01e4630";

/** The states of an offer, in the order KEHOACH 10.10 reads them. */
export const ROLLOUT_STATES = ["DONE", "WAITING", "EXPIRED", "UPDATING", "STUCK", "ROLLED_BACK", "FAILED", "INTERRUPTED"] as const;
export type RolloutState = (typeof ROLLOUT_STATES)[number];

/** How an offer of a release stands for a board: still moving, finished, or ended without the release. */
export const ROLLOUT_SHOWS = ["active", "done", "failed"] as const;
export type RolloutShow = (typeof ROLLOUT_SHOWS)[number];

/** What a release's board list filters by: the ones an offer can go to now, then how its offer stands. */
export const RELEASE_BOARD_SHOWS = ["offerable", ...ROLLOUT_SHOWS] as const;
export type ReleaseBoardShow = (typeof RELEASE_BOARD_SHOWS)[number];

const STATE_DOC = {
  enum: ROLLOUT_STATES,
  enumName: "RolloutState",
  description:
    "DONE board chạy đúng bản; WAITING đã mời, board chưa báo; EXPIRED link hết hạn mà board chưa báo; UPDATING board đang ở app cứu hộ; " +
    "STUCK board ở app cứu hộ quá OTA_STUCK_MINUTES; " +
    "ROLLED_BACK firmware mới không tự xác nhận nên bị quay về; FAILED lần cập nhật lỗi, mã ở reason; INTERRUPTED board quay về bản cũ không kèm kết quả",
  example: "UPDATING",
} as const;
const REFUSAL_DOC =
  "Vì sao board chưa mời được, trống khi mời được: DEVICE_NOT_ACTIVE, DEVICE_OFFLINE, RELEASE_WRONG_TARGET, RELEASE_ALREADY_RUNNING, " +
  "RELEASE_NEEDS_FIRMWARE, RELEASE_LACKS_OBJECTS, RELEASE_BELOW_IMAGES, OTA_IN_PROGRESS";

export class OfferReleaseDto {
  @ApiProperty({ type: [String], description: `Mã các board được mời, tối đa ${BATCH_MAX} một lô`, example: [DEVICE_EXAMPLE] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BATCH_MAX)
  @Matches(DEVICE_ID, { each: true })
  deviceIds!: string[];
}

export class OfferRefusalView {
  @ApiProperty({ description: "Mã board không được mời", example: DEVICE_EXAMPLE })
  deviceId!: string;

  @ApiProperty({ description: `${REFUSAL_DOC}; thêm DEVICE_NOT_FOUND khi không có board ấy, BROKER_DOWN khi lời mời không đi được`, example: "DEVICE_OFFLINE" })
  code!: string;
}

export class OfferResultView {
  @ApiProperty({ type: [String], description: "Các board đã nhận down/ota", example: [DEVICE_EXAMPLE] })
  offered!: string[];

  @ApiProperty({ type: [OfferRefusalView], description: "Các board không được mời, mỗi board một mã" })
  refused!: OfferRefusalView[];
}

export class OfferReleaseBriefView {
  @ApiProperty({ format: "uuid", description: "Mã bản phát hành", example: RELEASE_ID_EXAMPLE })
  id!: string;

  @ApiProperty({ enum: ReleaseKind, enumName: "ReleaseKind", description: "Loại bản: FIRMWARE là ảnh app, MODELS là ảnh model tiếng nói, VISION là ảnh thị giác", example: "FIRMWARE" })
  kind!: ReleaseKind;

  @ApiProperty({ description: "Phiên bản của bản", example: "0.1.1" })
  version!: string;
}

export class OfferByView {
  @ApiProperty({ format: "uuid", description: "Mã tài khoản đã mời", example: "5f0c2a7e-1d2b-4c3a-9e8f-1a2b3c4d5e6f" })
  id!: string;

  @ApiProperty({ description: "Tên người đã mời", example: "Kỹ sư Một" })
  name!: string;
}

export class OfferView {
  @ApiProperty({ type: OfferReleaseBriefView, description: "Bản được mời" })
  release!: OfferReleaseBriefView;

  @ApiProperty(STATE_DOC)
  state!: RolloutState;

  @ApiPropertyOptional({
    nullable: true,
    description: "Với FAILED: lastOtaResult board báo, như FETCH_FAILED hay IMAGE_INVALID; với UPDATING: kết quả lần thử trước, nếu có",
    example: "FETCH_FAILED",
  })
  reason!: string | null;

  @ApiProperty({ description: "Board đang bận với lời mời này: lời mời mới tới nó bị từ chối OTA_IN_PROGRESS", example: true })
  busy!: boolean;

  @ApiProperty({ format: "date-time", description: "Lúc mời, giờ UTC", example: "2026-12-04T09:15:42.120Z" })
  offeredAt!: string;

  @ApiPropertyOptional({ type: OfferByView, nullable: true, description: "Người mời; trống khi api tự mời lại" })
  offeredBy!: OfferByView | null;

  @ApiProperty({ format: "date-time", description: "Lúc link tải hết hạn, giờ UTC", example: "2026-12-04T11:00:00.000Z" })
  linkExpiresAt!: string;

  @ApiPropertyOptional({ nullable: true, minimum: 0, maximum: 100, description: "Với UPDATING, STUCK: phần trăm ảnh app cứu hộ đã ghi ở lần thử đang chạy", example: 40 })
  progressPct!: number | null;

  @ApiProperty({ description: "Board đang cập nhật mà mất kết nối: đã nhận lời mời rồi rớt mạng, thường đang ở app cứu hộ không có mạng", example: false })
  offline!: boolean;

  @ApiPropertyOptional({ format: "date-time", nullable: true, description: "Lúc board báo lần đầu từ app cứu hộ trong lần cập nhật này, giờ UTC", example: "2026-12-04T09:16:10.000Z" })
  recoverySince!: string | null;
}

class RolloutBoardFields {
  @ApiProperty({ description: "Mã board", example: DEVICE_EXAMPLE })
  deviceId!: string;

  @ApiPropertyOptional({ nullable: true, description: "Tên dễ nhớ của board", example: "Board C phòng khách" })
  name!: string | null;

  @ApiProperty({ description: "Board đang nối broker", example: true })
  online!: boolean;

  @ApiPropertyOptional({ nullable: true, description: "Firmware board báo; recovery-<phiên bản> khi board đang ở app cứu hộ", example: "0.1.0" })
  fwVersion!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Ảnh model board báo", example: "img-3662f803" })
  modelsVersion!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Ảnh thị giác board báo, chỉ board có camera", example: "vis-238be802" })
  visionVersion!: string | null;
}

export class RolloutCountsView {
  @ApiProperty({ description: "Mọi board đã được mời", example: 9 })
  all!: number;

  @ApiProperty({ description: "Đang chạy: WAITING, UPDATING", example: 2 })
  active!: number;

  @ApiProperty({ description: "Số board đã chạy đúng bản được mời (DONE)", example: 6 })
  done!: number;

  @ApiProperty({ description: "Lỗi: EXPIRED, ROLLED_BACK, FAILED, INTERRUPTED", example: 1 })
  failed!: number;
}

export class ReleaseBoardRowView extends RolloutBoardFields {
  @ApiPropertyOptional({ type: OfferView, nullable: true, description: "Lời mời gần nhất tới board khi đó là lời mời bản này; trống nếu chưa mời hay đã mời bản khác" })
  offer!: OfferView | null;

  @ApiPropertyOptional({ nullable: true, description: REFUSAL_DOC, example: "RELEASE_ALREADY_RUNNING" })
  refusal!: string | null;
}

export class ReleaseBoardPageView {
  @ApiProperty({ type: [ReleaseBoardRowView], description: "Board cùng chip và board với bản, theo mã board" })
  rows!: ReleaseBoardRowView[];

  @ApiProperty({ description: "Số board khớp bộ lọc", example: 4 })
  total!: number;
}

export class ReleaseBoardCountsView extends RolloutCountsView {
  @ApiProperty({ description: "Board mời được bản này ngay", example: 3 })
  offerable!: number;
}

export class ListReleaseBoardsDto extends OffsetPageDto {
  @ApiPropertyOptional({ maxLength: SEARCH_MAX, description: "Tìm trong mã board và tên board (không phân biệt dấu)", example: "phòng khách" })
  @IsOptional()
  @IsString()
  @MaxLength(SEARCH_MAX)
  search?: string;

  @ApiPropertyOptional({
    enum: RELEASE_BOARD_SHOWS,
    description: "offerable: mời được ngay; active, done, failed: theo trạng thái lời mời bản này",
    example: "offerable",
  })
  @IsOptional()
  @IsIn(RELEASE_BOARD_SHOWS)
  show?: ReleaseBoardShow;
}

export class NewestReleaseView {
  @ApiProperty({ type: OfferReleaseBriefView, description: "Bản mới nhất cùng loại cho đúng chip và board" })
  release!: OfferReleaseBriefView;

  @ApiProperty({ format: "date-time", description: "Lúc api nhận bản, giờ UTC", example: "2026-12-04T09:15:42.120Z" })
  createdAt!: string;

  @ApiPropertyOptional({ nullable: true, description: "Ghi chú máy gửi kèm", example: "Sửa lỗi nối lại Wi-Fi" })
  note!: string | null;

  @ApiPropertyOptional({ nullable: true, description: REFUSAL_DOC, example: null })
  refusal!: string | null;
}

export class BoardUpdateView {
  @ApiProperty({ description: "api có BOARD_API_URL, tức mời được bản nào đó", example: true })
  enabled!: boolean;

  @ApiPropertyOptional({ type: OfferView, nullable: true, description: "Lời mời gần nhất tới board, trống khi chưa có" })
  offer!: OfferView | null;

  @ApiPropertyOptional({
    type: OfferReleaseBriefView,
    nullable: true,
    description: "Bước board tự cài sau lời mời đang chạy, khi lần bấm Cập nhật còn dở; trống khi lời mời ấy là bước cuối",
  })
  next!: OfferReleaseBriefView | null;

  @ApiProperty({ type: [NewestReleaseView], description: "Bản FIRMWARE, MODELS rồi VISION mới nhất cho chip và board của nó, loại nào chưa có bản thì vắng" })
  newest!: NewestReleaseView[];
}

export class ReleaseLinkDto {
  @ApiProperty({ description: "Hạn của link, giờ Unix tính bằng giây", example: 1796360400 })
  @Matches(/^\d{1,12}$/)
  exp!: string;

  @ApiProperty({ description: "Chữ ký HMAC của đường và hạn, base64url", example: "Qm9hcmQgQw" })
  @Matches(/^[A-Za-z0-9_-]{1,64}$/)
  sig!: string;
}

const PROJECT_DOC = {
  format: "uuid",
  description: "Chỉ board của dự án này, như khi danh sách Thiết bị đang lọc theo dự án (KẾ HOẠCH §10.10)",
  example: "7a1c3e5f-9b2d-4f6a-8c0e-2d4f6a8c0e1b",
} as const;

export class FleetQueryDto {
  @ApiPropertyOptional(PROJECT_DOC)
  @IsOptional()
  @IsUUID()
  projectId?: string;
}

export class UpdateFleetDto {
  @ApiPropertyOptional({ enum: CHIPS, description: "Chỉ board của chip này; để trống là mọi chip", example: "esp32s3" })
  @IsOptional()
  @IsIn(CHIPS)
  chip?: string;

  @ApiPropertyOptional({ description: "Chỉ board của loại này, như B hay C; để trống là mọi loại", example: "C" })
  @IsOptional()
  @Matches(BOARD)
  board?: string;

  @ApiPropertyOptional(PROJECT_DOC)
  @IsOptional()
  @IsUUID()
  projectId?: string;
}

export class FleetBoardView {
  @ApiProperty({ description: "Mã board", example: DEVICE_EXAMPLE })
  deviceId!: string;

  @ApiPropertyOptional({ nullable: true, description: "Tên dễ nhớ của board", example: "Board C phòng khách" })
  name!: string | null;

  @ApiProperty({ type: OfferReleaseBriefView, description: "Bản board sẽ được mời: firmware mới nhất nếu chưa chạy, rồi ảnh model, rồi ảnh thị giác" })
  step!: OfferReleaseBriefView;
}

export class FleetReleaseView extends OfferReleaseBriefView {
  @ApiProperty({ format: "date-time", description: "Lúc api nhận bản, giờ UTC", example: "2026-12-04T09:15:42.120Z" })
  createdAt!: string;

  @ApiPropertyOptional({ nullable: true, description: "Ghi chú máy gửi kèm", example: "Sửa lỗi nối lại Wi-Fi" })
  note!: string | null;
}

export class ListBoardReleasesDto extends OffsetPageDto {
  @ApiProperty({ enum: ReleaseKind, enumName: "ReleaseKind", description: "Loại bản cần đổi: FIRMWARE, MODELS hay VISION", example: "VISION" })
  @IsEnum(ReleaseKind)
  kind!: ReleaseKind;

  @ApiPropertyOptional({ maxLength: SEARCH_MAX, description: "Tìm trong phiên bản và ghi chú (không phân biệt dấu)", example: "COCO" })
  @IsOptional()
  @IsString()
  @MaxLength(SEARCH_MAX)
  search?: string;
}

export class BoardReleaseRowView extends FleetReleaseView {
  @ApiPropertyOptional({ nullable: true, description: "Với MODELS và VISION: firmware thấp nhất bản khai cần", example: "0.1.12" })
  minFwVersion!: string | null;

  @ApiPropertyOptional({ type: [String], nullable: true, description: "Với VISION: tên các lớp theo thứ tự kênh của mạng; trống với loại khác", example: ["person", "bicycle"] })
  classes!: string[] | null;

  @ApiPropertyOptional({
    nullable: true,
    description: `${REFUSAL_DOC}. RELEASE_ALREADY_RUNNING là bản board đang chạy; RELEASE_BELOW_IMAGES là firmware dưới minFwVersion của ảnh model hay ảnh thị giác board đang giữ; RELEASE_LACKS_OBJECTS là ảnh thị giác không nhận ra vật nào của một ảnh trong việc board đang dùng hay đang chờ`,
    example: null,
  })
  refusal!: string | null;
}

export class BoardReleasePageView {
  @ApiProperty({ type: [BoardReleaseRowView], description: "Các bản của trang này, mới nhất trước, kể cả bản cũ hơn bản board đang chạy" })
  rows!: BoardReleaseRowView[];

  @ApiProperty({ description: "Số bản khớp bộ lọc, dừng ở trần đếm", example: 6 })
  total!: number;

  @ApiProperty({ description: "false khi số đếm đã chạm trần", example: true })
  totalIsExact!: boolean;
}

export class FleetTargetView {
  @ApiProperty({ enum: CHIPS, description: "Chip của đích", example: "esp32s3" })
  chip!: string;

  @ApiProperty({ description: "Loại board của đích", example: "C" })
  board!: string;

  @ApiPropertyOptional({ type: FleetReleaseView, nullable: true, description: "Bản firmware mới nhất của đích, trống khi chưa có" })
  firmware!: FleetReleaseView | null;

  @ApiPropertyOptional({ type: FleetReleaseView, nullable: true, description: "Ảnh model mới nhất của đích, trống khi chưa có" })
  models!: FleetReleaseView | null;

  @ApiPropertyOptional({ type: FleetReleaseView, nullable: true, description: "Ảnh thị giác mới nhất của đích, chỉ đích có camera; trống khi chưa có" })
  vision!: FleetReleaseView | null;

  @ApiProperty({ description: "Số board đã nhận của đích", example: 12 })
  boards!: number;

  @ApiProperty({ description: "Số board chạy mọi bản mới nhất của đích: firmware, ảnh model, ảnh thị giác", example: 9 })
  current!: number;

  @ApiProperty({ description: "Số board chưa lên và mời được ngay", example: 2 })
  behind!: number;

  @ApiProperty({ description: "Số board chưa lên vì đang cập nhật", example: 1 })
  updating!: number;

  @ApiProperty({ description: "Số board chưa lên và đang offline nên chưa mời được", example: 0 })
  offline!: number;

  @ApiProperty({ description: "Số board chưa lên vì lý do khác, như ảnh model cần firmware mới hơn", example: 0 })
  blocked!: number;

  @ApiProperty({ description: "Số board có lời mời gần nhất kết thúc mà chưa lên bản (lỗi, bị quay về, bị ngắt, hết hạn)", example: 0 })
  failed!: number;

  @ApiProperty({ type: [FleetBoardView], description: "Tối đa 20 board mời được ngay, theo mã board, cho hộp xác nhận" })
  behindBoards!: FleetBoardView[];
}
