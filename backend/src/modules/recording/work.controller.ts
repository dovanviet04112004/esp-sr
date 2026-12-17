import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query } from "@nestjs/common";
import { ApiOkResponse, ApiOperation, ApiParam, ApiTags } from "@nestjs/swagger";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { AuditedInService } from "../../common/decorators/audited.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import { BatchView, eachOf, IdsDto } from "../../common/dto/batch.dto.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import { BoardWorkService } from "./board-work.service.js";
import { GiveWorkDto, GiveWorkView, ListWorkDto, WorkDetailView, WorkPageView, WorkView } from "./dto/recording.dto.js";

const WORK_PARAM = { name: "id", description: "Mã việc thu", example: "3e2d1c0b-9a8f-4e7d-8c6b-5a4f3e2d1c0b" } as const;

/** The recording work given to boards (KEHOACH 10.7): one piece of work to many boards, each board's own people record it. */
@ApiTags("recording")
@ApiErrors(HttpStatus.UNAUTHORIZED, HttpStatus.FORBIDDEN)
@Roles("ADMIN", "ENGINEER")
@Controller("recording/work")
export class WorkController {
  constructor(private readonly work: BoardWorkService) {}

  @Get()
  @ApiOperation({
    summary: "Các việc thu đã giao cho board theo trang, mới giao trước: lọc còn mở và theo board",
    description: "Mỗi việc kèm board, số câu, kiểu đọc, số lần, số người đã ghi tên và tiến độ cộng của mọi người (KẾ HOẠCH §10.7).",
  })
  @ApiOkResponse({ type: WorkPageView, description: "Một trang việc thu và tổng số" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  list(@Query() query: ListWorkDto): Promise<Page<WorkView>> {
    return this.work.works(query);
  }

  @Post()
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Giao một việc thu cho nhiều board cùng lúc",
    description:
      "Mỗi board nhận một việc: đúng các câu đã chọn cùng câu gần giống của các từ đánh thức trong đó, kiểu đọc và số lần; việc cũ chưa xong " +
      "của board đóng, mẫu đã thu vẫn giữ. Người đã ghi tên trên board và còn phiếu được mở phần việc ngay; người mới tự ghi tên trên " +
      "trang của board (KẾ HOẠCH §10.7). Board không có trong sổ bị bỏ (DEVICE_NOT_FOUND), loại board không có trang thu mẫu bị bỏ " +
      "(BOARD_NO_PAGE), board chưa có chủ bị bỏ (BOARD_NO_OWNER). dryRun chỉ xem trước. Chủ mỗi board được báo. Một dòng kiểm toán " +
      "work.give.",
  })
  @ApiOkResponse({ type: GiveWorkView, description: "Mỗi người đọc bao nhiêu, board nào nhận, board nào bị thay việc, board nào bị bỏ" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.CONFLICT)
  give(@Body() body: GiveWorkDto, @CurrentViewer() viewer: Viewer): Promise<GiveWorkView> {
    return this.work.give(body, viewer);
  }

  @Get(":id")
  @ApiParam(WORK_PARAM)
  @ApiOperation({ summary: "Một việc thu: board, câu, kiểu, lần, và từng người đã ghi tên với phiếu và tiến độ" })
  @ApiOkResponse({ type: WorkDetailView, description: "Việc thu" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  get(@Param("id", ParseUUIDPipe) id: string): Promise<WorkDetailView> {
    return this.work.work(id);
  }

  @Post(":id/close")
  @ApiParam(WORK_PARAM)
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Huỷ một việc thu: mọi phần việc còn mở của nó đóng, board nhận việc rỗng",
    description: "Mẫu đã thu vẫn giữ. Không có thì WORK_NOT_FOUND, đã đóng thì WORK_CLOSED. Một dòng kiểm toán work.close.",
  })
  @ApiOkResponse({ type: WorkView, description: "Việc vừa đóng" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT)
  close(@Param("id", ParseUUIDPipe) id: string, @CurrentViewer() viewer: Viewer): Promise<WorkView> {
    return this.work.closeWork(id, viewer);
  }

  @Post("close-many")
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Huỷ nhiều việc thu",
    description: "Như huỷ từng việc: các phần việc còn mở đóng, mẫu đã thu giữ, board nhận việc rỗng; việc đã đóng bỏ qua (WORK_CLOSED). Tối đa 500 mã một lô; mã bị từ chối nằm trong skipped kèm mã lý do (KẾ HOẠCH §10.12).",
  })
  @ApiOkResponse({ type: BatchView, description: "Số đã làm và các mã bỏ qua" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  closeMany(@Body() body: IdsDto, @CurrentViewer() viewer: Viewer): Promise<BatchView> {
    return eachOf(body.ids, (id) => this.work.closeWork(id, viewer));
  }
}
