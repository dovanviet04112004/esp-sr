import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query, Res, StreamableFile } from "@nestjs/common";
import { ApiOkResponse, ApiOperation, ApiParam, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { AuditedInService } from "../../common/decorators/audited.decorator.js";
import { Public } from "../../common/decorators/public.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import {
  BoardReleasePageView,
  type BoardReleaseRowView,
  BoardUpdateView,
  FleetQueryDto,
  FleetTargetView,
  ListBoardReleasesDto,
  ListReleaseBoardsDto,
  OfferReleaseDto,
  OfferResultView,
  ReleaseBoardCountsView,
  ReleaseBoardPageView,
  ReleaseLinkDto,
  UpdateFleetDto,
} from "./dto/rollout.dto.js";
import { RolloutsService } from "./rollouts.service.js";
import { StartVisionSwitchDto, VisionPlanQueryDto, VisionPlanView, VisionSwitchView } from "./dto/vision-switch.dto.js";
import { VisionSwitchService } from "./vision-switch.service.js";

const RELEASE_PARAM = { name: "id", description: "Mã bản phát hành", example: "3c1e9f2a-5b7d-4e8f-a1b2-c3d4e5f6a7b8" } as const;
const DEVICE_PARAM = { name: "deviceId", description: "Mã board", example: "sr-30eda01e4630" } as const;
const BINARY = { schema: { type: "string", format: "binary" } } as const;
const REFUSALS =
  "DEVICE_NOT_ACTIVE, DEVICE_OFFLINE, RELEASE_WRONG_TARGET (bản cho chip hay board khác), RELEASE_ALREADY_RUNNING (đã chạy bản ấy, hay firmware mới hơn), " +
  "RELEASE_NEEDS_FIRMWARE (ảnh MODELS hay VISION cần firmware từ minFwVersion của nó), RELEASE_LACKS_OBJECTS (ảnh VISION không nhận ra vật nào " +
  "của một ảnh trong việc board đang dùng hay đang chờ), RELEASE_BELOW_IMAGES (firmware dưới minFwVersion của ảnh " +
  "model hay ảnh thị giác board đang giữ, khi board đang đạt mức ấy), OTA_IN_PROGRESS, BROKER_DOWN. api không có BOARD_API_URL thì OTA_OFF. " +
  "Mỗi board được mời một dòng kiểm toán release.offer.";
const SWITCH_STEPS =
  "Bước: SET chờ board dùng bộ có vật mới, OTA chờ board chạy model mới, PRUNE chờ board dùng bộ đã bỏ vật cũ, DONE, CANCELLED.";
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

/** The device list's Bản mới nhất card and a board's Cập nhật card (KEHOACH 10.10, 10.12). */
@ApiTags("rollouts")
@ApiErrors(HttpStatus.UNAUTHORIZED, HttpStatus.FORBIDDEN)
@Roles("ADMIN", "ENGINEER")
@Controller("rollouts")
export class RolloutsController {
  constructor(
    private readonly rollouts: RolloutsService,
    private readonly switches: VisionSwitchService,
  ) {}

  @Get("fleet")
  @ApiOperation({
    summary: "Thẻ Bản mới nhất: mỗi chip và board có bản phát hành, bản mới nhất của từng loại kèm ghi chú, và board của nó đứng đâu so với chúng",
  })
  @ApiOkResponse({ type: [FleetTargetView], description: "Mỗi đích một mục, theo chip rồi board; với dự án thì chỉ đích có board trong dự án" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  fleet(@Query() query: FleetQueryDto): Promise<FleetTargetView[]> {
    return this.rollouts.fleet(query.projectId);
  }

  @Post("update")
  @HttpCode(HttpStatus.OK)
  @AuditedInService()
  @ApiOperation({
    summary: "Cập nhật cả đội hay cả dự án: mọi board đã nhận, hay chỉ board của một chip và board, của một dự án, lên bản mới nhất của từng loại",
    description:
      "Như bấm Cập nhật ở từng board: api mời bước đầu (firmware mới nhất nếu chưa chạy, rồi ảnh model, rồi ảnh thị giác) và tự mời " +
      `bước kế khi board báo đã lên bước trước. Board đã chạy mọi bản mới nhất không được nhắc tới. Dự án không có thì PROJECT_NOT_FOUND. ${REFUSALS}`,
  })
  @ApiOkResponse({ type: OfferResultView, description: "Board đã mời và board không mời được kèm mã" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  updateFleet(@Body() body: UpdateFleetDto, @CurrentViewer() viewer: Viewer): Promise<OfferResultView> {
    return this.rollouts.updateFleet(viewer, body);
  }

  @Get(":deviceId")
  @ApiParam(DEVICE_PARAM)
  @ApiOperation({
    summary: "Thẻ Cập nhật của một board: lời mời gần nhất, bước board tự cài sau nó, và bản mới nhất của từng loại cho chip và board của nó",
    description: `Mỗi bản kèm lý do chưa mời được, trống khi mời được. ${STATES}`,
  })
  @ApiOkResponse({ type: BoardUpdateView, description: "Tình trạng cập nhật của board" })
  @ApiErrors(HttpStatus.NOT_FOUND)
  board(@Param("deviceId") deviceId: string): Promise<BoardUpdateView> {
    return this.rollouts.board(deviceId);
  }

  @Get(":deviceId/releases")
  @ApiParam(DEVICE_PARAM)
  @ApiOperation({
    summary: "Hộp Đổi của một board: mọi bản một loại cho chip và board của nó, mới trước, mỗi bản kèm lý do chưa mời được",
    description:
      "Gồm cả bản cũ hơn bản board đang chạy: mời một bản bằng POST /releases/:id/offer với đúng board này đưa riêng nó về bản ấy. " +
      "Bản board đang chạy mang RELEASE_ALREADY_RUNNING. Board chưa báo chip hay loại board thì trang rỗng.",
  })
  @ApiOkResponse({ type: BoardReleasePageView, description: "Một trang bản, mới nhất trước" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  releases(@Param("deviceId") deviceId: string, @Query() query: ListBoardReleasesDto): Promise<Page<BoardReleaseRowView>> {
    return this.rollouts.boardReleases(deviceId, query);
  }

  @Post(":deviceId/update")
  @HttpCode(HttpStatus.OK)
  @AuditedInService()
  @ApiParam(DEVICE_PARAM)
  @ApiOperation({
    summary: "Cập nhật một board lên bản mới nhất của từng loại: bước đầu mời ngay, mỗi bước kế mời khi board báo đã lên bước trước",
    description:
      "Thứ tự: firmware mới nhất của chip và board ấy nếu chưa chạy, rồi ảnh model, rồi ảnh thị giác. Bước kết thúc mà chưa lên bản thì dừng. " +
      `Board đã chạy mọi bản mới nhất thì RELEASE_ALREADY_RUNNING ở refused. ${REFUSALS}`,
  })
  @ApiOkResponse({ type: OfferResultView, description: "Board đã mời, hay lý do nó chưa mời được" })
  @ApiErrors(HttpStatus.NOT_FOUND)
  updateBoard(@Param("deviceId") deviceId: string, @CurrentViewer() viewer: Viewer): Promise<OfferResultView> {
    return this.rollouts.updateBoard(deviceId, viewer);
  }

  @Get(":deviceId/vision-switch")
  @ApiParam(DEVICE_PARAM)
  @ApiOperation({
    summary: "Lần đổi model thị giác gần nhất của board, đang chạy hay đã xong (KẾ HOẠCH §10.10)",
    description: `${SWITCH_STEPS} Board chưa đổi lần nào thì trả null.`,
  })
  @ApiOkResponse({ type: VisionSwitchView, description: "Lần đổi gần nhất, hay null" })
  @ApiErrors(HttpStatus.NOT_FOUND)
  visionSwitch(@Param("deviceId") deviceId: string): Promise<VisionSwitchView | null> {
    return this.switches.current(deviceId);
  }

  @Get(":deviceId/vision-switch/plan")
  @ApiParam(DEVICE_PARAM)
  @ApiOperation({
    summary: "Hộp Sửa việc rồi đổi: các ảnh trong bộ việc của board mà model mới sẽ để trống vật, các lớp model mới nhận ra, các bộ việc khác",
    description: "Rỗng ở pictures thì bản ấy không vướng vật, mời thẳng được. Bản không phải VISION thì RELEASE_WRONG_KIND.",
  })
  @ApiOkResponse({ type: VisionPlanView, description: "Các ảnh cần chọn vật và các lớp để chọn" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT)
  visionPlan(@Param("deviceId") deviceId: string, @Query() query: VisionPlanQueryDto): Promise<VisionPlanView> {
    return this.switches.plan(deviceId, query.releaseId);
  }

  @Post(":deviceId/vision-switch")
  @AuditedInService()
  @ApiParam(DEVICE_PARAM)
  @ApiOperation({
    summary: "Sửa việc rồi đổi model thị giác của một board, một lần bấm (KẾ HOẠCH §10.10)",
    description:
      "Gửi đúng một trong picks và setId, không thì VALIDATION_FAILED. picks: thêm vật chọn vào từng ảnh (vật cũ giữ), gửi bộ của board như " +
      "nút Gửi, mời ảnh khi board dùng bộ ấy; khi board chạy model mới thì bỏ vật cũ và ghi câu mới, nếu không board nào cùng bộ còn cần vật " +
      "cũ. setId: mời ảnh ngay, và khi board chạy model mới thì chuyển nó sang bộ việc ấy. Từ chối: VISION_PICKS_INVALID (thiếu ảnh nào sẽ " +
      "trống, vật ngoài lớp của bản, hay quá bốn vật một ảnh), LINE_CHARS và LINE_LONG (câu không đọc được), ACTIVITY_OBJECTS_TOO_MANY (một " +
      "bộ quá 16 vật), VISION_SET_INVALID (bộ không phải bộ việc, chưa có việc, hay chính bộ đang dùng), VISION_SET_LACKS_OBJECTS (bộ ấy có " +
      "ảnh model mới không nhận ra vật nào), VISION_SWITCH_RUNNING (board đang có một lần đổi), và lý do của " +
      "bản trừ RELEASE_LACKS_OBJECTS, DEVICE_OFFLINE, OTA_IN_PROGRESS, BROKER_DOWN, những lý do lần đổi tự chờ qua. Một dòng kiểm toán " +
      "vision.switch kèm vật trước và sau của từng ảnh, hay bộ chuyển sang.",
  })
  @ApiOkResponse({ type: VisionSwitchView, description: "Lần đổi ở bước SET; đổi sang bộ khác mà mời được ngay thì ở OTA" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT)
  startVisionSwitch(@Param("deviceId") deviceId: string, @Body() body: StartVisionSwitchDto, @CurrentViewer() viewer: Viewer): Promise<VisionSwitchView> {
    return this.switches.start(deviceId, body, viewer);
  }

  @Post(":deviceId/vision-switch/cancel")
  @HttpCode(HttpStatus.OK)
  @AuditedInService()
  @ApiParam(DEVICE_PARAM)
  @ApiOperation({
    summary: "Huỷ lần đổi model thị giác đang chạy của board: dừng ở bước đang tới, vật đã thêm vẫn đúng với cả hai model",
    description: "Board không có lần đổi nào đang chạy thì VISION_SWITCH_NOT_RUNNING. Một dòng kiểm toán vision.cancel.",
  })
  @ApiOkResponse({ type: VisionSwitchView, description: "Lần đổi ở CANCELLED" })
  @ApiErrors(HttpStatus.NOT_FOUND, HttpStatus.CONFLICT)
  cancelVisionSwitch(@Param("deviceId") deviceId: string, @CurrentViewer() viewer: Viewer): Promise<VisionSwitchView> {
    return this.switches.cancel(deviceId, viewer);
  }

  @Post(":deviceId/vision-switch/retry")
  @HttpCode(HttpStatus.OK)
  @AuditedInService()
  @ApiParam(DEVICE_PARAM)
  @ApiOperation({
    summary: "Mời lại ảnh thị giác của lần đổi đang chờ ở OTA, như sau một lần cập nhật hỏng",
    description: `Chỉ ở bước OTA (VISION_SWITCH_NOT_AT_OTA). ${REFUSALS}`,
  })
  @ApiOkResponse({ type: VisionSwitchView, description: "Lần đổi, vẫn ở OTA" })
  @ApiErrors(HttpStatus.NOT_FOUND, HttpStatus.CONFLICT)
  retryVisionSwitch(@Param("deviceId") deviceId: string, @CurrentViewer() viewer: Viewer): Promise<VisionSwitchView> {
    return this.switches.retry(deviceId, viewer);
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
