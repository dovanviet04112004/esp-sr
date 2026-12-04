import { Body, Controller, HttpStatus, Param, Put } from "@nestjs/common";
import { ApiOkResponse, ApiOperation, ApiTags } from "@nestjs/swagger";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { AuditedInService } from "../../common/decorators/audited.decorator.js";
import { Scoped } from "../../common/decorators/scoped.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import { SpeakerListDto, SpeakerListSentView } from "./dto/speaker.dto.js";
import { SpeakersService } from "./speakers.service.js";

@ApiTags("speakers")
@ApiErrors(HttpStatus.UNAUTHORIZED)
@Controller("devices/:deviceId/speakers")
export class SpeakersController {
  constructor(private readonly speakers: SpeakersService) {}

  @Put()
  @Scoped("device", "deviceId")
  @AuditedInService()
  @ApiOperation({
    summary: "Gửi danh sách người nói của một board: bật tắt kiểm giọng, đổi tên, bỏ người",
    description:
      "Quản trị và chủ board. Dựng từ danh sách board báo gần nhất (chưa có thì SPEAKERS_UNKNOWN); người board chưa có thì SPEAKER_NEW, " +
      "vì người mới chỉ vào qua nhóm giọng đã đặt tên kèm phiếu. Gửi retained trên down/speakers nên board offline nhận khi nối lại.",
  })
  @ApiOkResponse({ type: SpeakerListSentView, description: "Đã gửi; board báo lại danh sách qua up/speakers" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT, HttpStatus.SERVICE_UNAVAILABLE)
  send(@Param("deviceId") deviceId: string, @Body() body: SpeakerListDto, @CurrentViewer() viewer: Viewer): Promise<SpeakerListSentView> {
    return this.speakers.send(deviceId, body, viewer);
  }
}
