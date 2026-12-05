import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query, Req } from "@nestjs/common";
import { ApiBody, ApiConsumes, ApiOkResponse, ApiOperation, ApiParam, ApiTags } from "@nestjs/swagger";
import type { Request } from "express";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { AuditedInService } from "../../common/decorators/audited.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import { SampleView } from "../samples/dto/sample.dto.js";
import { BoardWorkService } from "./board-work.service.js";
import {
  AssignDto,
  AssignView,
  ListSessionsDto,
  OpenSessionDto,
  SessionDefaultsView,
  SessionPageView,
  SessionRowView,
  SessionView,
  UploadSampleDto,
} from "./dto/recording.dto.js";
import { RecordingService } from "./recording.service.js";

const SESSION_PARAM = { name: "id", description: "Mã phiên thu", example: "3e2d1c0b-9a8f-4e7d-8c6b-5a4f3e2d1c0b" } as const;

@ApiTags("recording")
@ApiErrors(HttpStatus.UNAUTHORIZED, HttpStatus.FORBIDDEN)
@Roles("ADMIN", "ENGINEER")
@Controller("recording/sessions")
export class RecordingController {
  constructor(
    private readonly recording: RecordingService,
    private readonly work: BoardWorkService,
  ) {}

  @Get()
  @ApiOperation({ summary: "Các phiên thu theo trang, mới mở trước: lọc theo người nói và còn mở", description: "Mỗi phiên kèm số ô đã đầy trên số ô." })
  @ApiOkResponse({ type: SessionPageView, description: "Một trang phiên và tổng số" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  list(@Query() query: ListSessionsDto): Promise<Page<SessionRowView>> {
    return this.recording.list(query);
  }

  @Get("defaults")
  @ApiOperation({
    summary: "Kiểu đọc và số lần mặc định của một phiên thu, để hộp chọn điền sẵn",
    description: "SAMPLE_STYLES và SAMPLE_TAKES của api (KẾ HOẠCH §10.7); phiên nào cũng chọn được kiểu và số lần của riêng nó.",
  })
  @ApiOkResponse({ type: SessionDefaultsView, description: "Kiểu đọc theo thứ tự thu và số lần" })
  defaults(): SessionDefaultsView {
    return this.recording.defaults();
  }

  @Post()
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Mở một phiên thu cho một người nói có phiếu còn hiệu lực",
    description:
      "Không phiếu thì CONSENT_MISSING (KẾ HOẠCH §1.4). Kiểu đọc và số lần là styles, takes của thân, bỏ trống thì SAMPLE_STYLES, SAMPLE_TAKES. Không có câu " +
      "nào còn dùng thì PHRASES_NONE. Phiên này thu bằng micro của trình duyệt; phiên trên board do Giao thu trên board mở. Một dòng kiểm " +
      "toán session.open.",
  })
  @ApiOkResponse({ type: SessionView, description: "Phiên vừa mở với mọi ô của nó" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT)
  open(@Body() body: OpenSessionDto, @CurrentViewer() viewer: Viewer): Promise<SessionView> {
    return this.recording.open(body, viewer);
  }

  @Post("assign")
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Giao thu trên board: mỗi người được chọn một phiên thu trên board ấy, việc thu xuống board, chủ board được báo",
    description:
      "Như gán người vào kiosk của face attendance (KẾ HOẠCH §10.7): người không có phiếu còn hiệu lực bị bỏ (CONSENT_MISSING), người đã có " +
      "việc chưa xong trên board ấy bị bỏ (ALREADY_ON_BOARD), người không có trong sổ bị bỏ (SPEAKER_NOT_FOUND). dryRun chỉ xem trước. Board " +
      "không có trong sổ thì DEVICE_NOT_FOUND; loại board không có trang thu mẫu (RECORDING_BOARDS) thì BOARD_NO_PAGE; không câu nào còn " +
      "dùng thì PHRASES_NONE. Một dòng kiểm toán session.assign.",
  })
  @ApiOkResponse({ type: AssignView, description: "Ai lên board, ai bị bỏ và vì sao" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT)
  assign(@Body() body: AssignDto, @CurrentViewer() viewer: Viewer): Promise<AssignView> {
    return this.work.assign(body, viewer);
  }

  @Get(":id")
  @ApiParam(SESSION_PARAM)
  @ApiOperation({ summary: "Một phiên thu: các câu, kiểu đọc, và mẫu mới nhất của từng ô kèm kết quả kiểm" })
  @ApiOkResponse({ type: SessionView, description: "Phiên" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  get(@Param("id", ParseUUIDPipe) id: string): Promise<SessionView> {
    return this.recording.get(id);
  }

  @Post(":id/close")
  @ApiParam(SESSION_PARAM)
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Đóng một phiên thu trước khi đủ ô", description: "Phiên đã đóng thì SESSION_CLOSED. Một dòng kiểm toán session.close." })
  @ApiOkResponse({ type: SessionView, description: "Phiên đã đóng" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT)
  close(@Param("id", ParseUUIDPipe) id: string, @CurrentViewer() viewer: Viewer): Promise<SessionView> {
    return this.recording.close(id, viewer);
  }

  @Post(":id/samples")
  @ApiParam(SESSION_PARAM)
  @HttpCode(HttpStatus.OK)
  @ApiConsumes("audio/wav")
  @ApiBody({ description: "Tệp WAV 16 kHz, một kênh, 16 bit do trình duyệt đóng", schema: { type: "string", format: "binary" } })
  @ApiOperation({
    summary: "Gửi một mẫu vừa thu cho một ô của phiên: câu, kiểu đọc, lần",
    description:
      "Thân là tệp WAV nguyên vẹn. Tệp khác khuôn thì WAV_INVALID, dài quá SAMPLE_MAX_SECONDS thì WAV_TOO_LONG; ô đã có mẫu được nhận, chờ " +
      "duyệt hay đang kiểm thì SLOT_TAKEN; phiên đóng thì SESSION_CLOSED; phiên trên board thì SESSION_ON_BOARD; phiếu hết hiệu lực thì " +
      "CONSENT_MISSING. Mẫu vào hàng kiểm; kết " +
      "quả tới qua socket (KẾ HOẠCH §10.8).",
  })
  @ApiOkResponse({ type: SampleView, description: "Mẫu vừa lưu, đang chờ kiểm" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT, HttpStatus.PAYLOAD_TOO_LARGE, HttpStatus.SERVICE_UNAVAILABLE)
  upload(@Param("id", ParseUUIDPipe) id: string, @Query() slot: UploadSampleDto, @Req() req: Request): Promise<SampleView> {
    return this.recording.upload(id, slot, req);
  }
}
