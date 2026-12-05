import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiParam, ApiTags } from "@nestjs/swagger";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { AuditedInService } from "../../common/decorators/audited.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import { BatchView, eachOf, IdsDto } from "../../common/dto/batch.dto.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import { CommandsService } from "./commands.service.js";
import {
  CommandSetPageView,
  CommandSetRowView,
  CommandSetView,
  CreateCommandSetDto,
  ListCommandSetsDto,
  SendCommandSetDto,
  SentView,
  UpdateCommandSetDto,
} from "./dto/command-set.dto.js";

const SET_PARAM = { name: "id", description: "Mã bộ lệnh", example: "0b8f1c3e-7d2a-4f6b-9a1e-3c5d7e9f1a2b" } as const;

@ApiTags("commands")
@ApiErrors(HttpStatus.UNAUTHORIZED, HttpStatus.FORBIDDEN)
@Roles("ADMIN", "ENGINEER")
@Controller("command-sets")
export class CommandsController {
  constructor(private readonly commands: CommandsService) {}

  @Get()
  @ApiOperation({ summary: "Các bộ lệnh theo trang, tìm theo tên", description: "Mỗi dòng kèm số lệnh, số board đang dùng và số board chưa có bản mới." })
  @ApiOkResponse({ type: CommandSetPageView, description: "Một trang bộ lệnh và tổng số" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  list(@Query() query: ListCommandSetsDto): Promise<Page<CommandSetRowView>> {
    return this.commands.list(query);
  }

  @Get(":id")
  @ApiParam(SET_PARAM)
  @ApiOperation({ summary: "Một bộ lệnh: các lệnh theo thứ tự và vài board đang dùng nó" })
  @ApiOkResponse({ type: CommandSetView, description: "Bộ lệnh" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  get(@Param("id", ParseUUIDPipe) id: string): Promise<CommandSetView> {
    return this.commands.get(id);
  }

  @Post()
  @AuditedInService()
  @ApiOperation({
    summary: "Tạo một bộ lệnh",
    description: "Từ chối như host/commands.py: hai lệnh trùng mã hay trùng câu sau khi chuẩn hoá thì trả COMMAND_REPEATED, fields chỉ đúng các dòng.",
  })
  @ApiOkResponse({ type: CommandSetView, description: "Bộ lệnh vừa tạo" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.CONFLICT)
  @HttpCode(HttpStatus.OK)
  create(@Body() body: CreateCommandSetDto, @CurrentViewer() viewer: Viewer): Promise<CommandSetView> {
    return this.commands.create(body, viewer);
  }

  @Patch(":id")
  @ApiParam(SET_PARAM)
  @AuditedInService()
  @ApiOperation({
    summary: "Sửa tên, ghi chú hay các lệnh của một bộ",
    description: "Gửi commands là thay toàn bộ các lệnh. Board đang dùng bộ thành chưa có bản mới cho tới khi gửi lại.",
  })
  @ApiOkResponse({ type: CommandSetView, description: "Bộ lệnh sau khi sửa" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT)
  update(@Param("id", ParseUUIDPipe) id: string, @Body() body: UpdateCommandSetDto, @CurrentViewer() viewer: Viewer): Promise<CommandSetView> {
    return this.commands.update(id, body, viewer);
  }

  @Delete(":id")
  @ApiParam(SET_PARAM)
  @AuditedInService()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: "Xoá một bộ lệnh không board nào dùng", description: "Còn board dùng thì trả COMMAND_SET_IN_USE." })
  @ApiNoContentResponse({ description: "Đã xoá" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT)
  remove(@Param("id", ParseUUIDPipe) id: string, @CurrentViewer() viewer: Viewer): Promise<void> {
    return this.commands.remove(id, viewer);
  }

  @Post(":id/send")
  @ApiParam(SET_PARAM)
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Gửi bộ lệnh tới một hay nhiều board",
    description:
      "Đăng retained lên down/commands của từng board trong sổ, version là giờ Unix lúc gửi; board offline nhận khi nối lại. Cầu MQTT tắt thì trả BROKER_DOWN.",
  })
  @ApiOkResponse({ type: SentView, description: "Mã các board đã được gửi" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.SERVICE_UNAVAILABLE)
  send(@Param("id", ParseUUIDPipe) id: string, @Body() body: SendCommandSetDto, @CurrentViewer() viewer: Viewer): Promise<SentView> {
    return this.commands.send(id, body.deviceIds, viewer);
  }

  @Post(":id/send-behind")
  @ApiParam(SET_PARAM)
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Gửi bản mới nhất của bộ tới mọi board đang dùng nó mà chưa có bản ấy" })
  @ApiOkResponse({ type: SentView, description: "Mã các board đã được gửi" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.SERVICE_UNAVAILABLE)
  sendBehind(@Param("id", ParseUUIDPipe) id: string, @CurrentViewer() viewer: Viewer): Promise<SentView> {
    return this.commands.sendBehind(id, viewer);
  }

  @Post("delete-many")
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Xoá nhiều bộ lệnh không board nào dùng",
    description: "Bộ còn board dùng bỏ qua (COMMAND_SET_IN_USE). Một dòng kiểm toán mỗi bộ. Tối đa 500 mã một lô; mã bị từ chối nằm trong skipped kèm mã lý do (KẾ HOẠCH §10.12).",
  })
  @ApiOkResponse({ type: BatchView, description: "Số đã làm và các mã bỏ qua" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  deleteMany(@Body() body: IdsDto, @CurrentViewer() viewer: Viewer): Promise<BatchView> {
    return eachOf(body.ids, (id) => this.commands.remove(id, viewer));
  }
}
