import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post } from "@nestjs/common";
import { ApiOkResponse, ApiOperation, ApiParam, ApiTags } from "@nestjs/swagger";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { AuditedInService } from "../../common/decorators/audited.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import { ProjectAppliedView, ProjectView, UpdateProjectDto } from "./dto/project.dto.js";
import { ProjectsService } from "./projects.service.js";

const PROJECT_PARAM = { name: "id", description: "Mã dự án", example: "7a1c3e5f-9b2d-4f6a-8c0e-2d4f6a8c0e1b" } as const;

@ApiTags("devices")
@ApiErrors(HttpStatus.UNAUTHORIZED, HttpStatus.FORBIDDEN)
@Roles("ADMIN", "ENGINEER")
@Controller("projects")
export class ProjectsController {
  constructor(private readonly projects: ProjectsService) {}

  @Get()
  @ApiOperation({
    summary: "Mọi dự án theo tên, kèm số board, online, chờ nhận, có bản cập nhật và mặc định",
    description: "Dự án là một dòng sản phẩm; firmware báo khoá của nó trong up/status và api tạo dòng khi gặp khoá lạ (KẾ HOẠCH §10.6). USER không thấy dự án.",
  })
  @ApiOkResponse({ type: [ProjectView], description: "Các dự án" })
  list(): Promise<ProjectView[]> {
    return this.projects.list();
  }

  @Patch(":id")
  @AuditedInService()
  @ApiParam(PROJECT_PARAM)
  @ApiOperation({
    summary: "Đặt tên, mô tả, loại board, chip và mặc định của một dự án",
    description:
      "Mặc định (bộ lệnh, âm lượng) đi tới board khi nó được nhận; sửa mặc định không tự gửi lại cho board đã nhận, nút gửi lại làm việc đó. " +
      "Bộ lệnh không có thì COMMAND_SET_NOT_FOUND. Một dòng kiểm toán project.update.",
  })
  @ApiOkResponse({ type: ProjectView, description: "Dự án sau khi sửa" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  update(@Param("id", ParseUUIDPipe) id: string, @Body() body: UpdateProjectDto, @CurrentViewer() viewer: Viewer): Promise<ProjectView> {
    return this.projects.update(id, body, viewer);
  }

  @Post(":id/apply")
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiParam(PROJECT_PARAM)
  @ApiOperation({
    summary: "Gửi lại mặc định của dự án cho mọi board đã nhận của nó",
    description:
      "Bộ lệnh đi retained nên board offline nhận khi nối lại; âm lượng đi down/cmd nên chỉ tới board đang online, board offline nằm ở offline. " +
      "Mỗi board một dòng kiểm toán như gửi tay, và một dòng project.apply.",
  })
  @ApiOkResponse({ type: ProjectAppliedView, description: "Board đã nhận từng mặc định" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  apply(@Param("id", ParseUUIDPipe) id: string, @CurrentViewer() viewer: Viewer): Promise<ProjectAppliedView> {
    return this.projects.apply(id, viewer);
  }
}
