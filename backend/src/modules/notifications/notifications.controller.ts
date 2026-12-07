import { BadRequestException, Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query } from "@nestjs/common";
import { ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiParam, ApiTags } from "@nestjs/swagger";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { AuditedInService, NotAudited } from "../../common/decorators/audited.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import { BatchView, eachOf } from "../../common/dto/batch.dto.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import {
  IdsOfRowsDto,
  ListNotificationsDto,
  MarkedView,
  MarkNotificationsDto,
  NoticeCountsView,
  NoticePageView,
  NoticeRowView,
  PreferenceView,
  PushKeyView,
  SetPreferenceDto,
  SubscribeDto,
  SubscriptionView,
  SweptView,
  SWEEPS,
  UnsubscribeQueryDto,
  type MarkAction,
} from "./dto/notification.dto.js";
import { NoticeItemsService } from "./notice-items.service.js";
import { NoticeSweep } from "./notice-sweep.service.js";
import { NotificationsService } from "./notifications.service.js";
import { PushService } from "./push.service.js";

const NOTICE_PARAM = { name: "id", description: "Mã dòng thông báo", example: "3e1f5a7c-9b2d-4f6e-8a0c-2d4f6b8a0c1e" } as const;
const DEVICE_PARAM = { name: "id", description: "Mã máy nhận đẩy", example: "4bb7fb6b-6b0f-42af-9b7a-2f2a5c7a23f7" } as const;
const SELECTION =
  "Nêu dòng đúng một cách: ids (dòng của chính mình), all kèm bộ lọc đang xem (status, category, search), hay deviceId (mọi dòng " +
  "về một board, trang của board gửi lúc mở); hai cách cùng lúc hay không cách nào là SELECTION_INVALID. Dòng của người khác không bao giờ đổi.";

@ApiTags("notifications")
@ApiErrors(HttpStatus.UNAUTHORIZED)
@Controller("notifications")
export class NotificationsController {
  constructor(
    private readonly notifications: NotificationsService,
    private readonly items: NoticeItemsService,
    private readonly sweep: NoticeSweep,
    private readonly push: PushService,
  ) {}

  @Get()
  @ApiOperation({
    summary: "Thông báo của chính người gọi theo trang, mới nổi lên trước: cần làm, chưa đọc, tất cả hay đã cất (KẾ HOẠCH §10.11)",
    description: "Mỗi dòng mang việc của nó (trạng thái, người xử lý, lúc xong) và chủ thể dựng lúc đọc: board người gọi không còn thấy thì ẩn.",
  })
  @ApiOkResponse({ type: NoticePageView, description: "Một trang thông báo, tổng và con trỏ trang kế" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  list(@CurrentViewer() viewer: Viewer, @Query() query: ListNotificationsDto): Promise<Page<NoticeRowView>> {
    return this.notifications.list(viewer, query);
  }

  @Get("counts")
  @ApiOperation({ summary: "Ba con số của chuông: chưa đọc, việc cần làm đang mở, việc khẩn đang mở" })
  @ApiOkResponse({ type: NoticeCountsView, description: "Ba số đếm của người gọi" })
  counts(@CurrentViewer() viewer: Viewer): Promise<NoticeCountsView> {
    return this.notifications.counts(viewer.userId);
  }

  @Get("preferences")
  @ApiOperation({ summary: "Các loại thông báo vai của người gọi nhận, mỗi loại một ô bật tắt cho mỗi kênh", description: "Ô của một việc khoá bật (mutable false)." })
  @ApiOkResponse({ type: [PreferenceView], description: "Mỗi loại một dòng, chia theo nhóm" })
  preferences(@CurrentViewer() viewer: Viewer): Promise<PreferenceView[]> {
    return this.notifications.preferences(viewer);
  }

  @Post("preferences")
  @NotAudited()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Bật hay tắt một loại thông báo cho chính mình",
    description: "Loại vai này không nhận trả NOTICE_NOT_FOUND; ô của một việc khoá bật trả NOTICE_CHANNEL_LOCKED. Tắt một loại tin thì dòng vẫn ghi, ở dạng đã cất.",
  })
  @ApiOkResponse({ type: [PreferenceView], description: "Các ô sau khi ghi" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT)
  setPreference(@CurrentViewer() viewer: Viewer, @Body() body: SetPreferenceDto): Promise<PreferenceView[]> {
    return this.notifications.setPreference(viewer, body);
  }

  @Post("read")
  @NotAudited()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Đánh dấu đã đọc các dòng của chính mình", description: SELECTION })
  @ApiOkResponse({ type: MarkedView, description: "Số dòng vừa đổi và ba con số sau khi đánh dấu" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  read(@CurrentViewer() viewer: Viewer, @Body() body: MarkNotificationsDto): Promise<MarkedView> {
    return this.mark(viewer, "read", body);
  }

  @Post("unread")
  @NotAudited()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Đánh dấu chưa đọc các dòng của chính mình", description: SELECTION })
  @ApiOkResponse({ type: MarkedView, description: "Số dòng vừa đổi và ba con số sau khi đánh dấu" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  unread(@CurrentViewer() viewer: Viewer, @Body() body: MarkNotificationsDto): Promise<MarkedView> {
    return this.mark(viewer, "unread", body);
  }

  @Post("archive")
  @NotAudited()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Cất các dòng của chính mình khỏi chuông; việc vẫn mở cho người khác trong nhóm", description: SELECTION })
  @ApiOkResponse({ type: MarkedView, description: "Số dòng vừa đổi và ba con số sau khi cất" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  archive(@CurrentViewer() viewer: Viewer, @Body() body: MarkNotificationsDto): Promise<MarkedView> {
    return this.mark(viewer, "archive", body);
  }

  @Post("unarchive")
  @NotAudited()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Bỏ cất các dòng của chính mình", description: SELECTION })
  @ApiOkResponse({ type: MarkedView, description: "Số dòng vừa đổi và ba con số sau khi bỏ cất" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  unarchive(@CurrentViewer() viewer: Viewer, @Body() body: MarkNotificationsDto): Promise<MarkedView> {
    return this.mark(viewer, "unarchive", body);
  }

  @Post("resolve")
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Xong việc của các dòng nêu tên: đóng tay một tình trạng mình đã biết",
    description:
      "Chỉ dòng của chính mình còn trong nhóm và loại đóng tay được (board offline, thẻ nhớ, GPS, RAM thấp, cập nhật hỏng, lần chụp chưa đủ, " +
      "sức khoẻ hệ thống). Loại khác bỏ qua với NOTICE_ITEM_NOT_RESOLVABLE, việc đã đóng với NOTICE_ITEM_CLOSED, dòng lạ với NOTICE_NOT_FOUND. " +
      "Một dòng kiểm toán notice.resolve mỗi việc. Tối đa 500 mã một lô (KẾ HOẠCH §10.12).",
  })
  @ApiOkResponse({ type: BatchView, description: "Số việc đã đóng và các dòng bỏ qua kèm mã" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  resolve(@CurrentViewer() viewer: Viewer, @Body() body: IdsOfRowsDto): Promise<BatchView> {
    return eachOf(body.ids, (id) => this.items.resolve(viewer, id));
  }

  @Post("sweeps/:name")
  @Roles("ADMIN")
  @HttpCode(HttpStatus.OK)
  @ApiParam({ name: "name", enum: SWEEPS, description: "sweep: lượt quét thông báo; retain: dọn dòng quá hạn giữ" })
  @ApiOperation({ summary: "Chạy ngay một lượt của thông báo thay vì chờ lịch", description: "Tên lạ trả NOTICE_SWEEP_UNKNOWN." })
  @ApiOkResponse({ type: SweptView, description: "Lượt đã chạy xong" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.FORBIDDEN)
  async runSweep(@Param("name") name: string): Promise<SweptView> {
    if (!(SWEEPS as readonly string[]).includes(name)) {
      throw new BadRequestException("NOTICE_SWEEP_UNKNOWN");
    }
    await (name === "retain" ? this.sweep.retain() : this.sweep.sweep());
    return { name };
  }

  @Get("push-key")
  @ApiOperation({
    summary: "Khoá công khai trình duyệt dùng để đăng ký nhận thông báo đẩy",
    description: "publicKey là null khi máy chủ chưa có khoá VAPID: đẩy tới máy đang tắt, chuông vẫn chạy (KẾ HOẠCH §10.11).",
  })
  @ApiOkResponse({ type: PushKeyView, description: "Khoá công khai VAPID, hay null" })
  pushKey(): PushKeyView {
    return { publicKey: this.push.key() };
  }

  @Get("subscriptions")
  @ApiOperation({ summary: "Các máy đang nhận thông báo đẩy của chính người gọi, máy bật gần nhất trước", description: "Không kèm khoá của đăng ký." })
  @ApiOkResponse({ type: [SubscriptionView], description: "Mỗi máy một dòng" })
  subscriptions(@CurrentViewer() viewer: Viewer): Promise<SubscriptionView[]> {
    return this.push.subscriptions(viewer.userId);
  }

  @Delete("subscriptions/:id")
  @NotAudited()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiParam(DEVICE_PARAM)
  @ApiOperation({
    summary: "Gỡ một máy của chính mình khỏi thông báo đẩy",
    description: "Máy ấy thôi nhận, các máy khác không đổi. Máy của tài khoản khác trả PUSH_DEVICE_NOT_FOUND, như máy không có.",
  })
  @ApiNoContentResponse({ description: "Đã gỡ máy ấy" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  dropSubscription(@CurrentViewer() viewer: Viewer, @Param("id", ParseUUIDPipe) id: string): Promise<void> {
    return this.push.drop(viewer.userId, id);
  }

  @Post("subscribe")
  @NotAudited()
  @ApiOperation({
    summary: "Đăng ký trình duyệt này nhận thông báo đẩy",
    description:
      "Gửi lại cùng endpoint thì cập nhật khoá và ngôn ngữ. Endpoint phải là https của một dịch vụ đẩy trong PUSH_ENDPOINT_HOSTS, " +
      "không thì PUSH_ENDPOINT_REFUSED; endpoint tài khoản khác đang giữ thì PUSH_ENDPOINT_TAKEN; máy chủ chưa có khoá VAPID thì PUSH_OFF.",
  })
  @ApiCreatedResponse({ type: SubscriptionView, description: "Máy đã đăng ký, không kèm khoá" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.CONFLICT)
  subscribe(@CurrentViewer() viewer: Viewer, @Body() body: SubscribeDto): Promise<SubscriptionView> {
    return this.push.subscribe(viewer.userId, body);
  }

  @Delete("subscribe")
  @NotAudited()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: "Gỡ trình duyệt này khỏi thông báo đẩy",
    description: "Chỉ máy mang endpoint ấy của chính người gọi; các máy khác vẫn nhận. Thiếu endpoint thì PUSH_ENDPOINT_REQUIRED, không bao giờ hiểu là mọi máy.",
  })
  @ApiNoContentResponse({ description: "Đã gỡ, hay máy ấy không có" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  unsubscribe(@CurrentViewer() viewer: Viewer, @Query() query: UnsubscribeQueryDto): Promise<void> {
    return this.push.unsubscribe(viewer.userId, query.endpoint);
  }

  @Get(":id")
  @ApiParam(NOTICE_PARAM)
  @ApiOperation({ summary: "Một dòng thông báo của chính người gọi", description: "Dòng của người khác trả NOTICE_NOT_FOUND." })
  @ApiOkResponse({ type: NoticeRowView, description: "Dòng ấy, việc và chủ thể của nó" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  one(@CurrentViewer() viewer: Viewer, @Param("id", ParseUUIDPipe) id: string): Promise<NoticeRowView> {
    return this.notifications.one(viewer, id);
  }

  private mark(viewer: Viewer, action: MarkAction, body: MarkNotificationsDto): Promise<MarkedView> {
    return this.notifications.mark(viewer, action, body);
  }
}
