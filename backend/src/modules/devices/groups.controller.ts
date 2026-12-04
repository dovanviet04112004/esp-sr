import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post } from "@nestjs/common";
import { ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiParam, ApiTags } from "@nestjs/swagger";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { AuditedInService } from "../../common/decorators/audited.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import { CreateGroupDto, GroupMembersDto, GroupMembersView, GroupView, RenameGroupDto } from "./dto/group.dto.js";
import { GroupsService } from "./groups.service.js";

const GROUP_PARAM = { name: "id", description: "Mã nhóm", example: "2c4e6a8b-0d1f-4a3c-8e5b-7d9f1b3c5e7a" } as const;

@ApiTags("devices")
@ApiErrors(HttpStatus.UNAUTHORIZED, HttpStatus.FORBIDDEN)
@Roles("ADMIN", "ENGINEER")
@Controller("device-groups")
export class GroupsController {
  constructor(private readonly groups: GroupsService) {}

  @Get()
  @ApiOperation({ summary: "Mọi nhóm board theo tên, kèm số board và số luật nhắc dùng nhóm, cho bộ lọc của danh sách Thiết bị" })
  @ApiOkResponse({ type: [GroupView], description: "Các nhóm" })
  list(): Promise<GroupView[]> {
    return this.groups.list();
  }

  @Post()
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Tạo một nhóm board, thường từ các dòng vừa chọn ở danh sách Thiết bị",
    description: "Tên trùng thì GROUP_NAME_TAKEN; board không có trong sổ thì bỏ qua. Một dòng kiểm toán group.create.",
  })
  @ApiOkResponse({ type: GroupView, description: "Nhóm vừa tạo" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.CONFLICT)
  create(@CurrentViewer() viewer: Viewer, @Body() body: CreateGroupDto): Promise<GroupView> {
    return this.groups.create(viewer, body);
  }

  @Patch(":id")
  @ApiParam(GROUP_PARAM)
  @AuditedInService()
  @ApiOperation({ summary: "Đổi tên một nhóm", description: "Tên trùng thì GROUP_NAME_TAKEN. Một dòng kiểm toán group.update." })
  @ApiOkResponse({ type: GroupView, description: "Nhóm sau khi đổi" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT)
  rename(@CurrentViewer() viewer: Viewer, @Param("id", ParseUUIDPipe) id: string, @Body() body: RenameGroupDto): Promise<GroupView> {
    return this.groups.rename(viewer, id, body.name);
  }

  @Delete(":id")
  @ApiParam(GROUP_PARAM)
  @AuditedInService()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: "Xoá một nhóm; các board vẫn ở trong sổ", description: "Nhóm còn luật nhắc dùng thì GROUP_IN_USE. Một dòng kiểm toán group.delete." })
  @ApiNoContentResponse({ description: "Đã xoá" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT)
  remove(@CurrentViewer() viewer: Viewer, @Param("id", ParseUUIDPipe) id: string): Promise<void> {
    return this.groups.remove(viewer, id);
  }

  @Post(":id/add")
  @ApiParam(GROUP_PARAM)
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Đưa các board vào một nhóm; board đã ở trong hay không có trong sổ thì bỏ qua", description: "Một dòng kiểm toán group.members." })
  @ApiOkResponse({ type: GroupMembersView, description: "Nhóm và số board vừa thêm" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  add(@CurrentViewer() viewer: Viewer, @Param("id", ParseUUIDPipe) id: string, @Body() body: GroupMembersDto): Promise<GroupMembersView> {
    return this.groups.add(viewer, id, body.deviceIds);
  }

  @Post(":id/remove")
  @ApiParam(GROUP_PARAM)
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Bỏ các board khỏi một nhóm; board vẫn ở trong sổ", description: "Một dòng kiểm toán group.members." })
  @ApiOkResponse({ type: GroupMembersView, description: "Nhóm và số board vừa bỏ" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  drop(@CurrentViewer() viewer: Viewer, @Param("id", ParseUUIDPipe) id: string, @Body() body: GroupMembersDto): Promise<GroupMembersView> {
    return this.groups.drop(viewer, id, body.deviceIds);
  }
}
