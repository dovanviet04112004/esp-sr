import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from "@nestjs/common";
import { ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiParam, ApiTags } from "@nestjs/swagger";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { AuditedInService } from "../../common/decorators/audited.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { Scoped } from "../../common/decorators/scoped.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import { BoardWorkService } from "./board-work.service.js";
import { AddRecordersDto, RecordersAddedView, RecorderView } from "./dto/recording.dto.js";

const DEVICE_PARAM = { name: "deviceId", description: "Mã board", example: "sr-30eda01e4630" } as const;

/** A board's recorders (KEHOACH 10.7): one owner, many people recorded on it. */
@ApiTags("recording")
@ApiErrors(HttpStatus.UNAUTHORIZED, HttpStatus.FORBIDDEN)
@Controller("devices")
export class RecordersController {
  constructor(private readonly work: BoardWorkService) {}

  @Get(":deviceId/recorders")
  @Scoped("device", "deviceId")
  @ApiParam(DEVICE_PARAM)
  @ApiOperation({
    summary: "Người thu của một board: phiếu còn hạn không, việc đang thu và tiến độ",
    description: "Quản trị, kỹ sư và chủ board (chỉ xem). Người đã bị xoá giọng không hiện (KẾ HOẠCH §10.7).",
  })
  @ApiOkResponse({ type: [RecorderView], description: "Người thu, ai vào trước đứng trước" })
  @ApiErrors(HttpStatus.NOT_FOUND)
  list(@Param("deviceId") deviceId: string): Promise<RecorderView[]> {
    return this.work.recorders(deviceId);
  }

  @Post(":deviceId/recorders")
  @Roles("ADMIN", "ENGINEER")
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiParam(DEVICE_PARAM)
  @ApiOperation({
    summary: "Thêm người vào danh sách người thu của board",
    description:
      "Chỉ người có phiếu TRAINING hay EVALUATION còn hiệu lực; người khác bị bỏ với lý do CONSENT_MISSING hay SPEAKER_NOT_FOUND. " +
      "Board không có trang thì BOARD_NO_PAGE. Thêm chưa giao việc: giao thu là bước riêng. Một dòng kiểm toán device.recorders.",
  })
  @ApiOkResponse({ type: RecordersAddedView, description: "Ai đã thêm, ai bị bỏ và vì sao" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT)
  add(@Param("deviceId") deviceId: string, @Body() body: AddRecordersDto, @CurrentViewer() viewer: Viewer): Promise<RecordersAddedView> {
    return this.work.addRecorders(deviceId, body.speakerIds, viewer);
  }

  @Delete(":deviceId/recorders/:speakerId")
  @Roles("ADMIN", "ENGINEER")
  @AuditedInService()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiParam(DEVICE_PARAM)
  @ApiParam({ name: "speakerId", description: "Mã người đọc mẫu", example: "7a000000-0000-4000-8000-000000000001" })
  @ApiOperation({
    summary: "Gỡ một người khỏi danh sách người thu của board",
    description: "Việc thu đang mở của người ấy trên board đóng lại và board nhận việc mới. Không có trong danh sách thì RECORDER_NOT_FOUND.",
  })
  @ApiNoContentResponse({ description: "Đã gỡ" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  async remove(
    @Param("deviceId") deviceId: string,
    @Param("speakerId", ParseUUIDPipe) speakerId: string,
    @CurrentViewer() viewer: Viewer,
  ): Promise<void> {
    await this.work.removeRecorder(deviceId, speakerId, viewer);
  }
}
