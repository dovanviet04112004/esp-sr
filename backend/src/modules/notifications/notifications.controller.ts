import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query } from "@nestjs/common";
import { ApiOkResponse, ApiOperation, ApiParam, ApiTags } from "@nestjs/swagger";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import { BatchView, eachOf, IdsDto } from "../../common/dto/batch.dto.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import { ListNotificationsDto, NotificationCountsView, NotificationPageView, type NotificationView } from "./dto/notification.dto.js";
import { NotificationsService } from "./notifications.service.js";

const NOTICE_PARAM = { name: "id", description: "Mã thông báo", example: "3e1f5a7c-9b2d-4f6e-8a0c-2d4f6b8a0c1e" } as const;

@ApiTags("notifications")
@ApiErrors(HttpStatus.UNAUTHORIZED)
@Controller("notifications")
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  @ApiOperation({ summary: "Thông báo của chính người gọi theo trang, mới trước: việc cần làm, chưa đọc hay tất cả" })
  @ApiOkResponse({ type: NotificationPageView, description: "Một trang thông báo và tổng số" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  list(@CurrentViewer() viewer: Viewer, @Query() query: ListNotificationsDto): Promise<Page<NotificationView>> {
    return this.notifications.list(viewer, query);
  }

  @Get("counts")
  @ApiOperation({ summary: "Số thông báo chưa đọc và số việc cần làm chưa xong của người gọi, cho chuông" })
  @ApiOkResponse({ type: NotificationCountsView, description: "Hai số đếm" })
  counts(@CurrentViewer() viewer: Viewer): Promise<NotificationCountsView> {
    return this.notifications.counts(viewer);
  }

  @Post("read-all")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Đánh dấu mọi thông báo của người gọi là đã đọc; việc cần làm vẫn chờ Xong" })
  @ApiOkResponse({ type: NotificationCountsView, description: "Số đếm sau khi đánh dấu" })
  readAll(@CurrentViewer() viewer: Viewer): Promise<NotificationCountsView> {
    return this.notifications.readAll(viewer);
  }

  @Post(":id/read")
  @ApiParam(NOTICE_PARAM)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Đánh dấu một thông báo của người gọi là đã đọc", description: "Thông báo của người khác trả NOTIFICATION_NOT_FOUND." })
  @ApiOkResponse({ type: NotificationCountsView, description: "Số đếm sau khi đánh dấu" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  read(@CurrentViewer() viewer: Viewer, @Param("id", ParseUUIDPipe) id: string): Promise<NotificationCountsView> {
    return this.notifications.read(viewer, id);
  }

  @Post(":id/done")
  @ApiParam(NOTICE_PARAM)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Xong một việc cần làm: nó rời tab Cần làm và tính là đã đọc", description: "Thông báo của người khác trả NOTIFICATION_NOT_FOUND." })
  @ApiOkResponse({ type: NotificationCountsView, description: "Số đếm sau khi đánh dấu" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  done(@CurrentViewer() viewer: Viewer, @Param("id", ParseUUIDPipe) id: string): Promise<NotificationCountsView> {
    return this.notifications.done(viewer, id);
  }

  @Post("read-many")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Đánh dấu đã đọc nhiều thông báo",
    description: "Chỉ thông báo của chính mình; cái không phải của mình bỏ qua. Tối đa 500 mã một lô; mã bị từ chối nằm trong skipped kèm mã lý do (KẾ HOẠCH §10.12).",
  })
  @ApiOkResponse({ type: BatchView, description: "Số đã làm và các mã bỏ qua" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  readMany(@Body() body: IdsDto, @CurrentViewer() viewer: Viewer): Promise<BatchView> {
    return eachOf(body.ids, (id) => this.notifications.read(viewer, id));
  }

  @Post("done-many")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Đánh dấu xong nhiều việc cần làm",
    description: "Chỉ thông báo của chính mình; cái không phải của mình bỏ qua. Tối đa 500 mã một lô; mã bị từ chối nằm trong skipped kèm mã lý do (KẾ HOẠCH §10.12).",
  })
  @ApiOkResponse({ type: BatchView, description: "Số đã làm và các mã bỏ qua" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  doneMany(@Body() body: IdsDto, @CurrentViewer() viewer: Viewer): Promise<BatchView> {
    return eachOf(body.ids, (id) => this.notifications.done(viewer, id));
  }
}
