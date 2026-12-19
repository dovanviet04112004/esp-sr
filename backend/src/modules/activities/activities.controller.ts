import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Put } from "@nestjs/common";
import { ApiAcceptedResponse, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiParam, ApiTags } from "@nestjs/swagger";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { AuditedInService } from "../../common/decorators/audited.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { Scoped } from "../../common/decorators/scoped.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import { BoardOps } from "../devices/board-ops.service.js";
import { SentView } from "../devices/dto/device.dto.js";
import { ActivitiesService } from "./activities.service.js";
import {
  ActivityLineDto,
  ActivityListView,
  ActivityOptionsView,
  ActivityView,
  BoardActivitiesView,
  CreateActivityDto,
  ObjectChoicesView,
  SaveSharedLinesDto,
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
    description: "Kèm giọng đang chờ bao nhiêu câu và container đọc giọng có chạy không. Việc nằm trong bộ lệnh, và xuống board cùng bộ lệnh.",
  })
  @ApiOkResponse({ type: ActivityListView, description: "Các loại việc" })
  list(): Promise<ActivityListView> {
    return this.activities.list();
  }

  @Get("options")
  @ApiOperation({
    summary: "Các loại việc, gọn, cho bộ lọc và lúc gắn việc",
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
    description:
      "Lớp của mọi ảnh thị giác đã phát hành, để soạn trước được bộ việc cho model mới (KẾ HOẠCH §10.10). missing đếm các board mà model đang " +
      "chạy không nhận ra vật ấy: ảnh chỉ đòi vật như thế thì bộ việc không gửi tới board ấy được (SET_LACKS_OBJECTS).",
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
      "setIds cho việc vào các bộ việc; bộ lệnh thường thì SET_MIXED, một bộ quá 12 việc thì ACTIVITY_TOO_MANY, quá 16 vật khác nhau thì " +
      "ACTIVITY_OBJECTS_TOO_MANY.",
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
    description: `${LINES} Gửi actions là thay mọi hành động của việc. Mã việc không đổi theo tên. Board dùng các bộ lệnh có việc này chỉ có bản mới sau khi gửi lại bộ. ` +
      "Việc khác ở mọi bộ việc: setIds thiếu một bộ đang có nó thì ACTIVITY_BUILT_IN.",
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
  @ApiOperation({ summary: "Xoá một loại việc", description: "Nhật ký đã ghi giữ tên và luật của lúc ấy. Board vẫn giữ việc tới khi bộ lệnh của nó được gửi lại. Việc khác có sẵn ở mọi bộ việc nên không xoá được: ACTIVITY_BUILT_IN." })
  @ApiNoContentResponse({ description: "Đã xoá" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT)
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
