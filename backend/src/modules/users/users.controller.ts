import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post } from "@nestjs/common";
import { ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags } from "@nestjs/swagger";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { AuditedInService } from "../../common/decorators/audited.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import { CreateUserDto, SetPasswordDto, UpdateUserDto, UserView } from "./dto/user.dto.js";
import { UsersService } from "./users.service.js";

@ApiTags("users")
@Roles("ADMIN")
@ApiErrors(HttpStatus.UNAUTHORIZED, HttpStatus.FORBIDDEN)
@Controller("users")
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @ApiOperation({ summary: "Mọi tài khoản, tài khoản đang mở trước" })
  @ApiOkResponse({ type: [UserView], description: "Danh sách tài khoản" })
  list(): Promise<UserView[]> {
    return this.users.list();
  }

  @Post()
  @AuditedInService()
  @ApiOperation({ summary: "Mở một tài khoản", description: "Người dùng cuối là vai USER; board giao cho họ ở sổ thiết bị." })
  @ApiCreatedResponse({ type: UserView, description: "Tài khoản vừa mở" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.CONFLICT)
  create(@Body() body: CreateUserDto, @CurrentViewer() viewer: Viewer): Promise<UserView> {
    return this.users.create(body, viewer);
  }

  @Patch(":id")
  @AuditedInService()
  @ApiOperation({
    summary: "Đổi tên, vai, hay khoá và mở lại một tài khoản",
    description: "Đổi vai hay khoá thì mọi phiên của người ấy đóng ngay; ADMIN đang mở cuối cùng không bị hạ vai hay khoá (LAST_ADMIN).",
  })
  @ApiOkResponse({ type: UserView, description: "Tài khoản sau khi đổi" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT)
  update(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: UpdateUserDto,
    @CurrentViewer() viewer: Viewer,
  ): Promise<UserView> {
    return this.users.update(id, body, viewer);
  }

  @Post(":id/password")
  @HttpCode(HttpStatus.NO_CONTENT)
  @AuditedInService()
  @ApiOperation({ summary: "Đặt lại mật khẩu cho một tài khoản", description: "Mọi phiên của người ấy đóng ngay." })
  @ApiNoContentResponse({ description: "Đã đặt" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  setPassword(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: SetPasswordDto,
    @CurrentViewer() viewer: Viewer,
  ): Promise<void> {
    return this.users.setPassword(id, body, viewer);
  }
}
