import { Body, ConflictException, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags } from "@nestjs/swagger";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { AuditedInService } from "../../common/decorators/audited.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import { BatchView, eachOf, IdsStateDto } from "../../common/dto/batch.dto.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import { MeView } from "../auth/dto/auth.dto.js";
import { CreateUserDto, ListUsersDto, SetPasswordDto, UpdateOwnDto, UpdateUserDto, UserCountsView, UserPageView, UserView } from "./dto/user.dto.js";
import { UsersService } from "./users.service.js";

@ApiTags("users")
@Roles("ADMIN")
@ApiErrors(HttpStatus.UNAUTHORIZED, HttpStatus.FORBIDDEN)
@Controller("users")
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @ApiOperation({
    summary: "Tài khoản theo trang: tìm theo tên, email hay số điện thoại, lọc theo vai và trạng thái, tài khoản đang mở trước",
    description: "Mỗi dòng kèm số board tài khoản ấy là chủ.",
  })
  @ApiOkResponse({ type: UserPageView, description: "Một trang tài khoản và tổng số khớp bộ lọc" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  list(@Query() query: ListUsersDto): Promise<Page<UserView>> {
    return this.users.list(query);
  }

  @Get("counts")
  @ApiOperation({ summary: "Số tài khoản theo vai và theo trạng thái, cho các lựa chọn của bộ lọc" })
  @ApiOkResponse({ type: UserCountsView, description: "Số đếm trên mọi tài khoản" })
  counts(): Promise<UserCountsView> {
    return this.users.counts();
  }

  @Post()
  @AuditedInService()
  @ApiOperation({
    summary: "Mở một tài khoản",
    description:
      "Người dùng cuối là vai USER và luôn có số điện thoại; mọi tài khoản có ít nhất email hay số điện thoại (thiếu thì VALIDATION_FAILED, " +
      "fields chỉ ô thiếu). Email hay số đã thuộc tài khoản khác trả EMAIL_TAKEN, PHONE_TAKEN.",
  })
  @ApiCreatedResponse({ type: UserView, description: "Tài khoản vừa mở" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.CONFLICT)
  create(@Body() body: CreateUserDto, @CurrentViewer() viewer: Viewer): Promise<UserView> {
    return this.users.create(body, viewer);
  }

  @Patch("me")
  @Roles("ADMIN", "ENGINEER", "USER")
  @AuditedInService()
  @ApiOperation({
    summary: "Sửa tên và liên hệ của chính mình",
    description:
      "Vai và khoá vẫn ở ADMIN. USER không bỏ được số điện thoại, và mỗi tài khoản giữ ít nhất email hay số điện thoại (VALIDATION_FAILED); " +
      "email hay số đã thuộc tài khoản khác trả EMAIL_TAKEN, PHONE_TAKEN.",
  })
  @ApiOkResponse({ type: MeView, description: "Tài khoản sau khi sửa" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.CONFLICT)
  updateOwn(@Body() body: UpdateOwnDto, @CurrentViewer() viewer: Viewer): Promise<MeView> {
    return this.users.updateOwn(viewer, body);
  }

  @Patch(":id")
  @AuditedInService()
  @ApiOperation({
    summary: "Đổi tên, liên hệ, vai, hay khoá và mở lại một tài khoản",
    description:
      "Đổi vai hay khoá thì mọi phiên của người ấy đóng ngay; ADMIN đang mở cuối cùng không bị hạ vai hay khoá (LAST_ADMIN). " +
      "Luật liên hệ như lúc mở tài khoản.",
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

  @Post("state-many")
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Khoá hay mở khoá nhiều tài khoản",
    description: "Không khoá chính mình (USER_SELF); luôn còn ít nhất một ADMIN mở. Khoá thì mọi phiên của người ấy đóng ngay. Một dòng kiểm toán user.update mỗi tài khoản. Tối đa 500 mã một lô; mã bị từ chối nằm trong skipped kèm mã lý do (KẾ HOẠCH §10.12).",
  })
  @ApiOkResponse({ type: BatchView, description: "Số đã làm và các mã bỏ qua" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  stateMany(@Body() body: IdsStateDto, @CurrentViewer() viewer: Viewer): Promise<BatchView> {
    return eachOf(body.ids, (id) => (id === viewer.userId ? Promise.reject(new ConflictException("USER_SELF")) : this.users.update(id, { active: body.active }, viewer)));
  }
}
