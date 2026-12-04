import { Body, Controller, HttpCode, HttpStatus, Post, Req, Res } from "@nestjs/common";
import { ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from "@nestjs/swagger";
import type { Request, Response } from "express";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { AuditedInService, NotAudited } from "../../common/decorators/audited.decorator.js";
import { Public } from "../../common/decorators/public.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import { actedAs } from "../../common/interceptors/audit.interceptor.js";
import { fromOf, SessionCookie } from "../auth/session-cookie.js";
import { ClaimsService } from "./claims.service.js";
import { ClaimCodeDto, ClaimedView, ClaimLinkDto, ClaimLinkView, ClaimSessionView, ClaimSignUpDto, ClaimView } from "./dto/claim.dto.js";

@ApiTags("claims")
@Controller("claims")
export class ClaimsController {
  constructor(
    private readonly claims: ClaimsService,
    private readonly cookie: SessionCookie,
  ) {}

  @Post("look")
  @Public()
  @NotAudited()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Board mà một link nhận máy trao, trước khi hỏi gì người mở link",
    description:
      "Link lạ, hết hạn, đã dùng hay board đã có chủ đều nhận cùng CLAIM_INVALID; một địa chỉ thử sai nhiều lần thì bị chặn một lúc (RATE_LIMITED).",
  })
  @ApiOkResponse({ type: ClaimView, description: "Board link này trao" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.TOO_MANY_REQUESTS)
  look(@Body() body: ClaimCodeDto, @Req() req: Request): Promise<ClaimView> {
    return this.claims.look(body.code, req.ip);
  }

  @Post("take")
  @Roles("USER")
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Nhận board của link về tài khoản đang đăng nhập",
    description:
      "Chỉ tài khoản USER; link dùng một lần. Hai người bấm cùng lúc thì một người được board, người kia nhận CLAIM_INVALID; " +
      "board vừa có chủ bằng đường khác thì CLAIM_TAKEN.",
  })
  @ApiOkResponse({ type: ClaimedView, description: "Board đã về tài khoản, ở trạng thái ACTIVE" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.UNAUTHORIZED, HttpStatus.FORBIDDEN, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT, HttpStatus.TOO_MANY_REQUESTS)
  async take(@Body() body: ClaimCodeDto, @CurrentViewer() viewer: Viewer, @Req() req: Request): Promise<ClaimedView> {
    return { deviceId: await this.claims.take(body.code, viewer, req.ip) };
  }

  @Post("sign-up")
  @Public()
  @AuditedInService()
  @ApiOperation({
    summary: "Tạo tài khoản USER và nhận board của link trong một bước",
    description:
      "Đăng ký chỉ có sau một link còn sống, không có cửa đăng ký mở (KẾ HOẠCH §10.6). Đặt cookie làm mới như đăng nhập. " +
      "Email đã có trả EMAIL_TAKEN; link chịu vài lần như vậy rồi hết dùng được.",
  })
  @ApiCreatedResponse({ type: ClaimSessionView, description: "Tài khoản đã tạo, đã đăng nhập, board đã về tài khoản" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT, HttpStatus.TOO_MANY_REQUESTS)
  async signUp(@Body() body: ClaimSignUpDto, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<ClaimSessionView> {
    const { tokens, deviceId } = await this.claims.signUp(body, fromOf(req));
    actedAs(req, tokens.user.id);
    return { deviceId, ...this.cookie.give(tokens, res) };
  }

  @Post("link")
  @Roles("ADMIN", "ENGINEER")
  @AuditedInService()
  @ApiOperation({
    summary: "Tạo link nhận máy cho một board chưa có chủ",
    description:
      "Cùng loại link board tự xin, sống CLAIM_LINK_HOURS giờ, để gửi cho người nhận board. Link mới thay link cũ của board; " +
      "board đã có chủ trả DEVICE_OWNED, khi đó đổi chủ ở trang của board.",
  })
  @ApiCreatedResponse({ type: ClaimLinkView, description: "Link và lúc hết hạn" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.UNAUTHORIZED, HttpStatus.FORBIDDEN, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT, HttpStatus.SERVICE_UNAVAILABLE)
  link(@Body() body: ClaimLinkDto, @CurrentViewer() viewer: Viewer): Promise<ClaimLinkView> {
    return this.claims.link(body.deviceId, viewer);
  }
}
