import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { ApiOkResponse, ApiOperation, ApiParam, ApiTags } from "@nestjs/swagger";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { AuditedInService } from "../../common/decorators/audited.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import {
  AssignCapturesDto,
  AssignedView,
  EntryCountsView,
  EntryFilterDto,
  EntryPageView,
  EntryView,
  ListEntriesDto,
  UnassignCapturesDto,
  UnassignedView,
  UpdateEntryDto,
} from "./dto/journal.dto.js";
import { JournalService } from "./journal.service.js";

const ENTRY_PARAM = { name: "id", description: "Mã lượt làm việc", example: "7c9e6679-7425-40de-944b-e07fc1f90ae7" } as const;

/** Pieces of work and their captures, every role its own (KEHOACH 10.17). */
@ApiTags("journal")
@ApiErrors(HttpStatus.UNAUTHORIZED)
@Controller("journal")
export class JournalController {
  constructor(private readonly journal: JournalService) {}

  @Get()
  @ApiOperation({
    summary: "Lượt làm việc theo trang, mới trước: tìm, lọc theo loại việc, trạng thái, board và ngày",
    description: "Mỗi lượt kèm từng hành động của việc, đã làm hay còn thiếu, và mọi lần chụp của nó. USER chỉ thấy lượt của board mình.",
  })
  @ApiOkResponse({ type: EntryPageView, description: "Một trang lượt, tổng số khớp và con trỏ trang sau" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  list(@Query() query: ListEntriesDto, @CurrentViewer() viewer: Viewer): Promise<Page<EntryView>> {
    return this.journal.list(viewer, query);
  }

  @Get("counts")
  @ApiOperation({ summary: "Tổng của tập đang lọc, số lượt theo từng lựa chọn của bộ lọc, và số lần chụp chưa gắn việc" })
  @ApiOkResponse({ type: EntryCountsView, description: "Số đếm trong phạm vi người gọi được thấy" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  counts(@Query() query: EntryFilterDto, @CurrentViewer() viewer: Viewer): Promise<EntryCountsView> {
    return this.journal.counts(viewer, query);
  }

  @Post("assign")
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Gắn các lần chụp lẻ vào một loại việc",
    description:
      "Lần chụp của cùng một board vào chung một lượt. USER chỉ gắn được lần chụp của mình. Lần chụp của lượt board dẫn thì bỏ qua; lần chụp " +
      "đã gắn tay trước đó thì chuyển sang lượt mới.",
  })
  @ApiOkResponse({ type: AssignedView, description: "Các lượt vừa lập" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  assign(@Body() body: AssignCapturesDto, @CurrentViewer() viewer: Viewer): Promise<AssignedView> {
    return this.journal.assign(viewer, body);
  }

  @Post("unassign")
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Bỏ gắn các lần chụp đã gắn tay", description: "Lượt không còn lần chụp nào thì mất. Lần chụp của lượt board dẫn thì bỏ qua." })
  @ApiOkResponse({ type: UnassignedView, description: "Số đã bỏ gắn" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  unassign(@Body() body: UnassignCapturesDto, @CurrentViewer() viewer: Viewer): Promise<UnassignedView> {
    return this.journal.unassign(viewer, body.captureIds);
  }

  @Patch(":id")
  @ApiParam(ENTRY_PARAM)
  @AuditedInService()
  @ApiOperation({
    summary: "Đổi việc của cả một lượt, khi board nghe nhầm tên việc",
    description: "Mọi lần chụp giữ nguyên, được xếp lại vào các hành động của việc đúng theo vật nhìn thấy. USER chỉ đổi được lượt của mình.",
  })
  @ApiOkResponse({ type: EntryView, description: "Lượt sau khi đổi" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  correct(@Param("id", ParseUUIDPipe) id: string, @Body() body: UpdateEntryDto, @CurrentViewer() viewer: Viewer): Promise<EntryView> {
    return this.journal.correct(viewer, id, body.activityId);
  }

  @Get(":id")
  @ApiParam(ENTRY_PARAM)
  @ApiOperation({ summary: "Một lượt làm việc: từng hành động, mọi lần chụp, lời ghi chú có phụ đề", description: "Lượt ngoài phạm vi người gọi trả ENTRY_NOT_FOUND." })
  @ApiOkResponse({ type: EntryView, description: "Lượt làm việc" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  get(@Param("id", ParseUUIDPipe) id: string, @CurrentViewer() viewer: Viewer): Promise<EntryView> {
    return this.journal.get(viewer, id);
  }
}
