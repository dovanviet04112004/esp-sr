import { Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe } from "@nestjs/common";
import { ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiParam, ApiTags } from "@nestjs/swagger";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { AuditedInService } from "../../common/decorators/audited.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { Scoped } from "../../common/decorators/scoped.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import { BoardWorkService } from "./board-work.service.js";
import { BoardRecordersView } from "./dto/recording.dto.js";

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
    summary: "Việc thu đang mở của một board và người thu của nó: giới, vùng, phiếu còn hiệu lực không, kiểu đọc đang tới và tiến độ",
    description:
      "Quản trị, kỹ sư và chủ board (chỉ xem). Người thu vào danh sách khi tự ghi tên trên trang của board; người đã bị xoá giọng " +
      "không hiện (KẾ HOẠCH §10.7).",
  })
  @ApiOkResponse({ type: BoardRecordersView, description: "Việc đang mở, hay null; người thu, ai vào trước đứng trước" })
  @ApiErrors(HttpStatus.NOT_FOUND)
  list(@Param("deviceId") deviceId: string): Promise<BoardRecordersView> {
    return this.work.recorders(deviceId);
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
