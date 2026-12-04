import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query, Res, StreamableFile } from "@nestjs/common";
import { ApiOkResponse, ApiOperation, ApiParam, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { AuditedInService } from "../../common/decorators/audited.decorator.js";
import { Public } from "../../common/decorators/public.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import {
  BoardUpdateView,
  FleetTargetView,
  ListReleaseBoardsDto,
  ListRolloutsDto,
  OfferReleaseDto,
  OfferResultView,
  ReleaseBoardCountsView,
  ReleaseBoardPageView,
  ReleaseLinkDto,
  RolloutCountsView,
  RolloutPageView,
  UpdateTargetDto,
} from "./dto/rollout.dto.js";
import { RolloutsService } from "./rollouts.service.js";

const RELEASE_PARAM = { name: "id", description: "Mã bản phát hành", example: "3c1e9f2a-5b7d-4e8f-a1b2-c3d4e5f6a7b8" } as const;
const DEVICE_PARAM = { name: "deviceId", description: "Mã board", example: "sr-30eda01e4630" } as const;
const BINARY = { schema: { type: "string", format: "binary" } } as const;
const REFUSALS =
  "DEVICE_NOT_ACTIVE, DEVICE_OFFLINE, RELEASE_WRONG_TARGET (bản cho chip hay board khác), RELEASE_ALREADY_RUNNING, RELEASE_NEEDS_FIRMWARE " +
  "(MODELS cần firmware từ minFwVersion), OTA_IN_PROGRESS, BROKER_DOWN. api không có BOARD_API_URL thì OTA_OFF. Mỗi board được mời một " +
  "dòng kiểm toán release.offer.";
const STATES =
  "Trạng thái suy lúc đọc từ up/status board gửi sau lời mời (KẾ HOẠCH §10.10): DONE, WAITING, EXPIRED, UPDATING, ROLLED_BACK, FAILED kèm mã, INTERRUPTED.";

/** Offering a release to boards, from a release's page (KEHOACH 10.10). */
@ApiTags("rollouts")
@ApiErrors(HttpStatus.UNAUTHORIZED, HttpStatus.FORBIDDEN)
@Roles("ADMIN", "ENGINEER")
@Controller("releases")
export class ReleaseRolloutController {
  constructor(private readonly rollouts: RolloutsService) {}

  @Get(":id/boards")
  @ApiParam(RELEASE_PARAM)
  @ApiOperation({
    summary: "Board cùng chip và board với một bản: phiên bản đang chạy, lời mời bản này và lý do chưa mời được",
    description: `Chỉ board đã nhận. ${STATES} Lọc offerable là board mời được ngay.`,
  })
  @ApiOkResponse({ type: ReleaseBoardPageView, description: "Một trang board, theo mã board" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  boards(@Param("id", ParseUUIDPipe) id: string, @Query() query: ListReleaseBoardsDto): Promise<ReleaseBoardPageView> {
    return this.rollouts.boardsOf(id, query);
  }

  @Get(":id/boards/counts")
  @ApiParam(RELEASE_PARAM)
  @ApiOperation({ summary: "Số board của một bản theo bộ lọc: mời được, đang chạy, xong, lỗi" })
  @ApiOkResponse({ type: ReleaseBoardCountsView, description: "Số đếm trên mọi board cùng đích" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  boardCounts(@Param("id", ParseUUIDPipe) id: string): Promise<ReleaseBoardCountsView> {
    return this.rollouts.boardCountsOf(id);
  }

  @Post(":id/offer")
  @HttpCode(HttpStatus.OK)
  @AuditedInService()
  @ApiParam(RELEASE_PARAM)
  @ApiOperation({
    summary: "Mời một bản tới một lô board: api gửi down/ota mang link tải ký có hạn tới từng board mời được",
    description:
      `Board không mời được nằm trong refused kèm mã: DEVICE_NOT_FOUND, ${REFUSALS}`,
  })
  @ApiOkResponse({ type: OfferResultView, description: "Board đã mời và board bị từ chối" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  offer(@Param("id", ParseUUIDPipe) id: string, @Body() body: OfferReleaseDto, @CurrentViewer() viewer: Viewer): Promise<OfferResultView> {
    return this.rollouts.offer(id, body.deviceIds, viewer);
  }

  @Post(":id/offer-all")
  @HttpCode(HttpStatus.OK)
  @AuditedInService()
  @ApiParam(RELEASE_PARAM)
  @ApiOperation({
    summary: "Mời một bản tới mọi board đã nhận cùng chip và board mời được ngay, như nút của trang một bản",
    description: `Board không mời được không nằm trong refused; mã của board mời mà hỏng giữa chừng có ở refused. ${REFUSALS}`,
  })
  @ApiOkResponse({ type: OfferResultView, description: "Board đã mời và board hỏng lúc mời" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  offerAll(@Param("id", ParseUUIDPipe) id: string, @CurrentViewer() viewer: Viewer): Promise<OfferResultView> {
    return this.rollouts.offerAll(id, viewer);
  }
}

/** The Rollout tab and a board's Cập nhật card (KEHOACH 10.10, 10.12). */
@ApiTags("rollouts")
@ApiErrors(HttpStatus.UNAUTHORIZED, HttpStatus.FORBIDDEN)
@Roles("ADMIN", "ENGINEER")
@Controller("rollouts")
export class RolloutsController {
  constructor(private readonly rollouts: RolloutsService) {}

  @Get()
  @ApiOperation({ summary: "Lời mời gần nhất của từng board, mời gần nhất trước: tìm theo board và phiên bản, lọc theo trạng thái", description: STATES })
  @ApiOkResponse({ type: RolloutPageView, description: "Một trang board đã được mời" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  list(@Query() query: ListRolloutsDto): Promise<RolloutPageView> {
    return this.rollouts.list(query);
  }

  @Get("fleet")
  @ApiOperation({
    summary: "Thẻ Bản cập nhật: mỗi chip và board có bản phát hành, bản firmware và ảnh model mới nhất, và board của nó đứng đâu so với chúng",
  })
  @ApiOkResponse({ type: [FleetTargetView], description: "Mỗi đích một mục, theo chip rồi board" })
  fleet(): Promise<FleetTargetView[]> {
    return this.rollouts.fleet();
  }

  @Post("update")
  @HttpCode(HttpStatus.OK)
  @AuditedInService()
  @ApiOperation({
    summary: "Đưa mọi board của một chip và board lên một bước: firmware mới nhất nếu chưa chạy, không thì ảnh model mới nhất",
    description: `Board đã chạy cả hai bản mới nhất không được nhắc tới. ${REFUSALS}`,
  })
  @ApiOkResponse({ type: OfferResultView, description: "Board đã mời và board không mời được kèm mã" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  updateTarget(@Body() body: UpdateTargetDto, @CurrentViewer() viewer: Viewer): Promise<OfferResultView> {
    return this.rollouts.updateTarget(body.chip, body.board, viewer);
  }

  @Get("counts")
  @ApiOperation({ summary: "Số board đã được mời theo trạng thái: đang chạy, xong, lỗi" })
  @ApiOkResponse({ type: RolloutCountsView, description: "Số đếm trên mọi lời mời gần nhất" })
  counts(): Promise<RolloutCountsView> {
    return this.rollouts.counts();
  }

  @Get(":deviceId")
  @ApiParam(DEVICE_PARAM)
  @ApiOperation({
    summary: "Thẻ Cập nhật của một board: lời mời gần nhất và bản FIRMWARE, MODELS mới nhất cho chip và board của nó",
    description: `Mỗi bản kèm lý do chưa mời được, trống khi mời được. ${STATES}`,
  })
  @ApiOkResponse({ type: BoardUpdateView, description: "Tình trạng cập nhật của board" })
  @ApiErrors(HttpStatus.NOT_FOUND)
  board(@Param("deviceId") deviceId: string): Promise<BoardUpdateView> {
    return this.rollouts.board(deviceId);
  }

  @Post(":deviceId/update")
  @HttpCode(HttpStatus.OK)
  @AuditedInService()
  @ApiParam(DEVICE_PARAM)
  @ApiOperation({
    summary: "Đưa một board lên một bước: firmware mới nhất của chip và board ấy nếu chưa chạy, không thì ảnh model mới nhất",
    description: `Board đã chạy cả hai bản mới nhất thì RELEASE_ALREADY_RUNNING ở refused. ${REFUSALS}`,
  })
  @ApiOkResponse({ type: OfferResultView, description: "Board đã mời, hay lý do nó chưa mời được" })
  @ApiErrors(HttpStatus.NOT_FOUND)
  updateBoard(@Param("deviceId") deviceId: string, @CurrentViewer() viewer: Viewer): Promise<OfferResultView> {
    return this.rollouts.updateBoard(deviceId, viewer);
  }
}

/** The file an update link names, for the board's recovery app, which holds no login (KEHOACH 7.6, 10.10). */
@ApiTags("rollouts")
@Controller("releases")
export class ReleaseImageController {
  constructor(private readonly rollouts: RolloutsService) {}

  @Get(":id/image/:deviceId")
  @Public()
  @ApiParam(RELEASE_PARAM)
  @ApiParam(DEVICE_PARAM)
  @ApiOperation({
    summary: "Tệp ảnh của một bản cho đúng board được mời, qua link ký có hạn trong down/ota",
    description:
      "Mở khi chữ ký khớp đường và hạn, link còn hạn, và bản ấy còn là lời mời gần nhất của board; không thì RELEASE_NOT_FOUND. Gửi nguyên tệp kèm " +
      "Content-Length, vì app cứu hộ chỉ xoá khe khi cỡ khớp.",
  })
  @ApiOkResponse({ description: "Cả tệp ảnh", content: { "application/octet-stream": BINARY } })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.SERVICE_UNAVAILABLE)
  async image(
    @Param("id", ParseUUIDPipe) id: string,
    @Param("deviceId") deviceId: string,
    @Query() query: ReleaseLinkDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const file = await this.rollouts.image(id, deviceId, query.exp, query.sig);
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("ETag", `"${file.sha256}"`);
    return new StreamableFile(file.stream, { type: "application/octet-stream", length: file.sizeBytes, disposition: `attachment; filename="${id}.bin"` });
  }
}
