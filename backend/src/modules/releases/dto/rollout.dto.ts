import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { ReleaseKind } from "@prisma/client";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsOptional, IsString, Matches, MaxLength } from "class-validator";

import { OffsetPageDto } from "../../../common/dto/pagination.dto.js";
import { BATCH_MAX, BOARD, CHIPS, DEVICE_ID } from "../../devices/dto/device.dto.js";

const SEARCH_MAX = 64;
const RELEASE_ID_EXAMPLE = "3c1e9f2a-5b7d-4e8f-a1b2-c3d4e5f6a7b8";
const DEVICE_EXAMPLE = "sr-30eda01e4630";

/** The states of an offer, in the order KEHOACH 10.10 reads them. */
export const ROLLOUT_STATES = ["DONE", "WAITING", "EXPIRED", "UPDATING", "ROLLED_BACK", "FAILED", "INTERRUPTED"] as const;
export type RolloutState = (typeof ROLLOUT_STATES)[number];

/** What the Rollout tab filters by: still moving, finished, or ended without the release. */
export const ROLLOUT_SHOWS = ["active", "done", "failed"] as const;
export type RolloutShow = (typeof ROLLOUT_SHOWS)[number];

/** What a release's board list filters by: the ones an offer can go to now, then as the Rollout tab. */
export const RELEASE_BOARD_SHOWS = ["offerable", ...ROLLOUT_SHOWS] as const;
export type ReleaseBoardShow = (typeof RELEASE_BOARD_SHOWS)[number];

const STATE_DOC = {
  enum: ROLLOUT_STATES,
  enumName: "RolloutState",
  description:
    "DONE board chạy đúng bản; WAITING đã mời, board chưa báo; EXPIRED link hết hạn mà board chưa báo; UPDATING board đang ở app cứu hộ; " +
    "ROLLED_BACK firmware mới không tự xác nhận nên bị quay về; FAILED lần cập nhật lỗi, mã ở reason; INTERRUPTED board quay về bản cũ không kèm kết quả",
  example: "UPDATING",
} as const;
const REFUSAL_DOC =
  "Vì sao board chưa mời được, trống khi mời được: DEVICE_NOT_ACTIVE, DEVICE_OFFLINE, RELEASE_WRONG_TARGET, RELEASE_ALREADY_RUNNING, " +
  "RELEASE_NEEDS_FIRMWARE, OTA_IN_PROGRESS";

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
}

export class RolloutRowView extends RolloutBoardFields {
  @ApiPropertyOptional({ nullable: true, description: "Chip board báo", example: "esp32s3" })
  chip!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Loại board", example: "C" })
  board!: string | null;

  @ApiProperty({ type: OfferView, description: "Lời mời gần nhất tới board" })
  offer!: OfferView;
}

export class RolloutPageView {
  @ApiProperty({ type: [RolloutRowView], description: "Các board của trang, mời gần nhất trước" })
  rows!: RolloutRowView[];

  @ApiProperty({ description: "Số board khớp bộ lọc", example: 3 })
  total!: number;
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

export class ListRolloutsDto extends OffsetPageDto {
  @ApiPropertyOptional({ maxLength: SEARCH_MAX, description: "Tìm trong mã board, tên board (không phân biệt dấu) và phiên bản được mời", example: "sr-30ed" })
  @IsOptional()
  @IsString()
  @MaxLength(SEARCH_MAX)
  search?: string;

  @ApiPropertyOptional({ enum: ROLLOUT_SHOWS, description: "active: đang chạy; done: xong; failed: kết thúc mà chưa lên bản", example: "failed" })
  @IsOptional()
  @IsIn(ROLLOUT_SHOWS)
  show?: RolloutShow;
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

  @ApiProperty({ type: [NewestReleaseView], description: "Bản FIRMWARE rồi bản MODELS mới nhất cho chip và board của nó, loại nào chưa có bản thì vắng" })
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

export class UpdateTargetDto {
  @ApiProperty({ enum: CHIPS, description: "Chip của đích", example: "esp32s3" })
  @IsIn(CHIPS)
  chip!: string;

  @ApiProperty({ description: "Loại board của đích, như B hay C", example: "C" })
  @Matches(BOARD)
  board!: string;
}

export class FleetBoardView {
  @ApiProperty({ description: "Mã board", example: DEVICE_EXAMPLE })
  deviceId!: string;

  @ApiPropertyOptional({ nullable: true, description: "Tên dễ nhớ của board", example: "Board C phòng khách" })
  name!: string | null;

  @ApiProperty({ type: OfferReleaseBriefView, description: "Bản board sẽ được mời: firmware mới nhất nếu chưa chạy, rồi ảnh model, rồi ảnh thị giác" })
  step!: OfferReleaseBriefView;
}

export class FleetTargetView {
  @ApiProperty({ enum: CHIPS, description: "Chip của đích", example: "esp32s3" })
  chip!: string;

  @ApiProperty({ description: "Loại board của đích", example: "C" })
  board!: string;

  @ApiPropertyOptional({ type: OfferReleaseBriefView, nullable: true, description: "Bản firmware mới nhất của đích, trống khi chưa có" })
  firmware!: OfferReleaseBriefView | null;

  @ApiPropertyOptional({ type: OfferReleaseBriefView, nullable: true, description: "Ảnh model mới nhất của đích, trống khi chưa có" })
  models!: OfferReleaseBriefView | null;

  @ApiPropertyOptional({ type: OfferReleaseBriefView, nullable: true, description: "Ảnh thị giác mới nhất của đích, chỉ đích có camera; trống khi chưa có" })
  vision!: OfferReleaseBriefView | null;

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
