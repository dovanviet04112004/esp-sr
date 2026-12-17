import { Body, Controller, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post } from "@nestjs/common";
import { ApiOkResponse, ApiOperation, ApiParam, ApiTags } from "@nestjs/swagger";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { AuditedInService } from "../../common/decorators/audited.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import { AssignCapturesDto, AssignedView, CorrectedView, UnassignCapturesDto, UnassignedView, UpdateEntryDto } from "./dto/journal.dto.js";
import { JournalService } from "./journal.service.js";

/** Which kind of work a capture belongs to, as people put it right; every role its own captures (KEHOACH 10.17). */
@ApiTags("journal")
@ApiErrors(HttpStatus.UNAUTHORIZED)
@Controller("journal")
export class JournalController {
  constructor(private readonly journal: JournalService) {}

  @Post("assign")
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Gắn các lần chụp lẻ vào một loại việc",
    description:
      "USER chỉ gắn được lần chụp của mình. Lần chụp của lượt board dẫn thì bỏ qua: đổi việc của cả lượt bằng PATCH /journal/{id}. Lần " +
      "chụp đã gắn tay trước đó thì chuyển sang việc mới.",
  })
  @ApiOkResponse({ type: AssignedView, description: "Số lần chụp đã gắn và số bỏ qua" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  assign(@Body() body: AssignCapturesDto, @CurrentViewer() viewer: Viewer): Promise<AssignedView> {
    return this.journal.assign(viewer, body);
  }

  @Post("unassign")
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Bỏ gắn các lần chụp đã gắn tay", description: "Lần chụp của lượt board dẫn thì bỏ qua." })
  @ApiOkResponse({ type: UnassignedView, description: "Số đã bỏ gắn" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  unassign(@Body() body: UnassignCapturesDto, @CurrentViewer() viewer: Viewer): Promise<UnassignedView> {
    return this.journal.unassign(viewer, body.captureIds);
  }

  @Patch(":id")
  @ApiParam({ name: "id", description: "Mã lượt làm việc (entry.id của lần chụp)", example: "7c9e6679-7425-40de-944b-e07fc1f90ae7" })
  @AuditedInService()
  @ApiOperation({
    summary: "Đổi việc của cả một lượt board dẫn, khi board nghe nhầm tên việc",
    description: "Mọi lần chụp giữ nguyên, được xếp lại vào các hành động của việc đúng theo vật nhìn thấy. USER chỉ đổi được lượt của mình.",
  })
  @ApiOkResponse({ type: CorrectedView, description: "Lượt sau khi đổi" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  correct(@Param("id", ParseUUIDPipe) id: string, @Body() body: UpdateEntryDto, @CurrentViewer() viewer: Viewer): Promise<CorrectedView> {
    return this.journal.correct(viewer, id, body.activityId);
  }
}
