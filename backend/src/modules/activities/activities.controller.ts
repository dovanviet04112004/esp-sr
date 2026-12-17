import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Put, Query } from "@nestjs/common";
import { ApiAcceptedResponse, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiParam, ApiTags } from "@nestjs/swagger";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { AuditedInService } from "../../common/decorators/audited.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { Scoped } from "../../common/decorators/scoped.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import { BoardOps } from "../devices/board-ops.service.js";
import { SentView } from "../devices/dto/device.dto.js";
import { ActivitiesService } from "./activities.service.js";
import {
  ActivitiesSentView,
  ActivityBoardPageView,
  ActivityBoardView,
  ActivityLineDto,
  ActivityListView,
  ActivityOptionsView,
  ActivityView,
  BoardActivitiesView,
  CreateActivityDto,
  ListActivityBoardsDto,
  ObjectChoicesView,
  SaveSharedLinesDto,
  SendActivitiesDto,
  SharedLinesView,
  StartActivityDto,
  UpdateActivityDto,
} from "./dto/activity.dto.js";

const ID_PARAM = { name: "id", description: "Mã bản ghi của loại việc", example: "5d2c7b1a-3e4f-4a6b-8c9d-1e2f3a4b5c6d" } as const;
const DEVICE_PARAM = { name: "deviceId", description: "Mã board", example: "sr-30eda01e4630" } as const;
const LINES =
  "Câu máy nói được đưa về chữ chuẩn trước khi lưu: viết hoa đầu câu, dấu câu sát chữ trước, hết bằng dấu chấm, hỏi hay than. Câu có ký " +
  "tự ngoài chữ và , . ? ! thì LINE_CHARS, quá 24 tiếng thì LINE_LONG; fields chỉ đúng câu.";

/** The kinds of work staff set up and send to boards (KEHOACH 10.17). */
@ApiTags("activities")
@ApiErrors(HttpStatus.UNAUTHORIZED, HttpStatus.FORBIDDEN)
@Controller("activities")
export class ActivitiesController {
  constructor(private readonly activities: ActivitiesService) {}

  @Get()
  @Roles("ADMIN", "ENGINEER")
  @ApiOperation({
    summary: "Mọi loại việc với các hành động, câu máy nói và giọng của từng câu",
    description: "Kèm giọng đang chờ bao nhiêu câu, container đọc giọng có chạy không, và số board chưa được gửi bản hiện tại.",
  })
  @ApiOkResponse({ type: ActivityListView, description: "Các loại việc" })
  list(): Promise<ActivityListView> {
    return this.activities.list();
  }

  @Get("options")
  @ApiOperation({
    summary: "Các loại việc đang bật, gọn, cho bộ lọc và lúc gắn việc",
    description: "Mọi vai đọc được. objects là mọi vật các hành động của việc đòi: ảnh có vật mà đúng một loại việc đòi thì web gợi ý loại ấy.",
  })
  @ApiOkResponse({ type: ActivityOptionsView, description: "Các lựa chọn" })
  options(): Promise<ActivityOptionsView> {
    return this.activities.options();
  }

  @Get("objects")
  @Roles("ADMIN", "ENGINEER")
  @ApiOperation({
    summary: "Vật chọn được cho hành động chụp ảnh: tên lớp của các ảnh thị giác đang chạy trên board có camera",
    description: "missing đếm các board mà model đang chạy không biết vật ấy: board ấy bỏ vật khỏi luật, nên không ai bị bắt chụp mãi (KẾ HOẠCH §3.22).",
  })
  @ApiOkResponse({ type: ObjectChoicesView, description: "Các vật, theo nhãn tiếng Việt" })
  objects(): Promise<ObjectChoicesView> {
    return this.activities.objects();
  }

  @Get("lines")
  @Roles("ADMIN", "ENGINEER")
  @ApiOperation({ summary: "Các câu mọi loại việc dùng chung: ảnh đạt, từng lỗi ảnh, cách bỏ qua, đã dừng, chưa xong" })
  @ApiOkResponse({ type: SharedLinesView, description: "Các câu và giọng của chúng" })
  lines(): Promise<SharedLinesView> {
    return this.activities.shared();
  }

  @Put("lines")
  @Roles("ADMIN", "ENGINEER")
  @AuditedInService()
  @ApiOperation({ summary: "Viết lại các câu dùng chung; text null là về câu gốc", description: LINES })
  @ApiOkResponse({ type: SharedLinesView, description: "Các câu sau khi sửa" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  saveLines(@Body() body: SaveSharedLinesDto, @CurrentViewer() viewer: Viewer): Promise<SharedLinesView> {
    return this.activities.saveShared(body, viewer);
  }

  @Get("boards")
  @Roles("ADMIN", "ENGINEER")
  @ApiOperation({
    summary: "Các board ghi nhật ký theo việc được, theo trang, board chưa có bản hiện tại trước",
    description: "clash nói vì sao không gửi được lúc này: ACTIVITIES_CLASH:<mã việc> khi trùng mã hay trùng câu với bộ lệnh của board, ACTIVITIES_TOO_MANY khi lệnh và việc quá 64 câu.",
  })
  @ApiOkResponse({ type: ActivityBoardPageView, description: "Một trang board" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  boards(@Query() query: ListActivityBoardsDto): Promise<Page<ActivityBoardView>> {
    return this.activities.boards(query);
  }

  @Post("send")
  @Roles("ADMIN", "ENGINEER")
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Gửi bộ việc hiện tại tới một hay nhiều board",
    description:
      "Đăng retained lên down/activities, board offline nhận khi nối lại. Câu chưa có giọng thì board phát tiếng bíp cùng nghĩa, và khi câu " +
      "cuối có giọng api tự gửi lại. Board không nhận được nằm trong skipped kèm lý do. Cầu MQTT tắt thì BROKER_DOWN.",
  })
  @ApiOkResponse({ type: ActivitiesSentView, description: "Board đã gửi và board bị bỏ qua" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.SERVICE_UNAVAILABLE)
  send(@Body() body: SendActivitiesDto, @CurrentViewer() viewer: Viewer): Promise<ActivitiesSentView> {
    return this.activities.send(body.deviceIds, viewer);
  }

  @Post("send-behind")
  @Roles("ADMIN", "ENGINEER")
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Gửi bộ việc hiện tại tới mọi board chưa có nó" })
  @ApiOkResponse({ type: ActivitiesSentView, description: "Board đã gửi và board bị bỏ qua" })
  @ApiErrors(HttpStatus.SERVICE_UNAVAILABLE)
  sendBehind(@CurrentViewer() viewer: Viewer): Promise<ActivitiesSentView> {
    return this.activities.sendBehind(viewer);
  }

  @Get(":id")
  @Roles("ADMIN", "ENGINEER")
  @ApiParam(ID_PARAM)
  @ApiOperation({ summary: "Một loại việc với các hành động, câu máy nói và giọng của từng câu" })
  @ApiOkResponse({ type: ActivityView, description: "Loại việc" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  get(@Param("id", ParseUUIDPipe) id: string): Promise<ActivityView> {
    return this.activities.get(id);
  }

  @Post()
  @Roles("ADMIN", "ENGINEER")
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Thêm một loại việc",
    description:
      `${LINES} Tên hay câu gọi trùng việc khác thì ACTIVITY_NAME_TAKEN, ACTIVITY_PHRASE_TAKEN. Vật không model nào biết thì ACTIVITY_OBJECT_UNKNOWN. ` +
      "Bật tối đa 12 việc (ACTIVITY_TOO_MANY) với tối đa 16 vật khác nhau (ACTIVITY_OBJECTS_TOO_MANY).",
  })
  @ApiOkResponse({ type: ActivityView, description: "Loại việc vừa tạo" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.CONFLICT)
  create(@Body() body: CreateActivityDto, @CurrentViewer() viewer: Viewer): Promise<ActivityView> {
    return this.activities.create(body, viewer);
  }

  @Patch(":id")
  @Roles("ADMIN", "ENGINEER")
  @ApiParam(ID_PARAM)
  @AuditedInService()
  @ApiOperation({
    summary: "Sửa một loại việc",
    description: `${LINES} Gửi actions là thay mọi hành động của việc. Mã việc không đổi theo tên. Board chỉ có bản mới sau khi gửi.`,
  })
  @ApiOkResponse({ type: ActivityView, description: "Loại việc sau khi sửa" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT)
  update(@Param("id", ParseUUIDPipe) id: string, @Body() body: UpdateActivityDto, @CurrentViewer() viewer: Viewer): Promise<ActivityView> {
    return this.activities.update(id, body, viewer);
  }

  @Put(":id/line")
  @Roles("ADMIN", "ENGINEER")
  @ApiParam(ID_PARAM)
  @AuditedInService()
  @ApiOperation({ summary: "Viết lại một câu máy nói của một loại việc; text null là xoá câu tự viết, về câu dựng từ khuôn", description: LINES })
  @ApiOkResponse({ type: ActivityView, description: "Loại việc sau khi sửa" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  setLine(@Param("id", ParseUUIDPipe) id: string, @Body() body: ActivityLineDto, @CurrentViewer() viewer: Viewer): Promise<ActivityView> {
    return this.activities.setLine(id, body, viewer);
  }

  @Delete(":id")
  @Roles("ADMIN", "ENGINEER")
  @ApiParam(ID_PARAM)
  @AuditedInService()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: "Xoá một loại việc", description: "Nhật ký đã ghi giữ tên và luật của lúc ấy. Board vẫn giữ bộ cũ tới lần gửi sau." })
  @ApiNoContentResponse({ description: "Đã xoá" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  remove(@Param("id", ParseUUIDPipe) id: string, @CurrentViewer() viewer: Viewer): Promise<void> {
    return this.activities.remove(id, viewer);
  }
}

/** What one board was sent, and beginning a piece of work on it from afar (KEHOACH 10.17). */
@ApiTags("activities")
@ApiErrors(HttpStatus.UNAUTHORIZED, HttpStatus.FORBIDDEN, HttpStatus.NOT_FOUND)
@Controller("devices/:deviceId/activities")
export class BoardActivitiesController {
  constructor(
    private readonly activities: ActivitiesService,
    private readonly ops: BoardOps,
  ) {}

  @Get()
  @Scoped("device", "deviceId")
  @ApiParam(DEVICE_PARAM)
  @ApiOperation({ summary: "Bộ việc gửi cuối cho một board: tên và câu gọi từng việc, board đã có bản mới chưa" })
  @ApiOkResponse({ type: BoardActivitiesView, description: "Bộ việc của board" })
  onBoard(@Param("deviceId") deviceId: string, @CurrentViewer() viewer: Viewer): Promise<BoardActivitiesView> {
    return this.activities.onBoard(deviceId, viewer);
  }

  @Post("start")
  @Scoped("device", "deviceId")
  @ApiParam(DEVICE_PARAM)
  @AuditedInService()
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: "Bảo board vào một việc như khi nghe câu gọi",
    description: "Board offline thì DEVICE_OFFLINE, không có tính năng ghi nhật ký theo việc thì FEATURE_MISSING. Board đang dở một lượt thì nó bỏ qua lệnh này.",
  })
  @ApiAcceptedResponse({ type: SentView, description: "Đã gửi" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.CONFLICT, HttpStatus.SERVICE_UNAVAILABLE)
  start(@Param("deviceId") deviceId: string, @Body() body: StartActivityDto, @CurrentViewer() viewer: Viewer): Promise<SentView> {
    return this.ops.startActivity(deviceId, body.key, viewer);
  }
}
