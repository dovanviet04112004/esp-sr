import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import { ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags } from "@nestjs/swagger";
import type { CookieOptions, Request, Response } from "express";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { AuditedInService, NotAudited } from "../../common/decorators/audited.decorator.js";
import { Public } from "../../common/decorators/public.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import { actedAs } from "../../common/interceptors/audit.interceptor.js";
import type { Env } from "../../config/env.schema.js";
import { AuthService, type IssuedTokens, type SignedInFrom } from "./auth.service.js";
import { JWT_ALGORITHM, REFRESH_COOKIE, REFRESH_PATH, ttlToMs, type RefreshClaims } from "./auth.types.js";
import { ChangePasswordDto, DocsPassView, LoginDto, MeView, SessionView } from "./dto/auth.dto.js";

const USER_AGENT_MAX = 256;

function fromOf(req: Request): SignedInFrom {
  return { userAgent: req.headers["user-agent"]?.slice(0, USER_AGENT_MAX), ip: req.ip };
}

@ApiTags("auth")
@Controller("auth")
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  @Post("login")
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Đổi email và mật khẩu lấy access token",
    description:
      "Đặt thêm cookie làm mới httpOnly. Email lạ, mật khẩu sai và tài khoản đã khoá nhận cùng CREDENTIALS_REJECTED; sai " +
      "nhiều lần thì email ấy bị khoá một lúc (AUTH_LOCKED), một địa chỉ thử quá nhiều email cũng vậy (RATE_LIMITED).",
  })
  @ApiOkResponse({ type: SessionView, description: "Đăng nhập được; cookie làm mới đã đặt" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.UNAUTHORIZED, HttpStatus.TOO_MANY_REQUESTS)
  async login(@Body() body: LoginDto, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<SessionView> {
    const tokens = await this.auth.signIn(body.email, body.password, fromOf(req));
    actedAs(req, tokens.user.id);
    return this.handOver(tokens, res);
  }

  @Post("refresh")
  @Public()
  @NotAudited()
  @ApiOperation({
    summary: "Đổi cookie làm mới lấy access token mới",
    description: "Cookie đổi theo mỗi lần gọi; một cookie cũ dùng lại thì phiên ấy đóng (REFRESH_REPLAYED).",
  })
  @ApiOkResponse({ type: SessionView, description: "Phiên còn sống; cookie làm mới đã thay" })
  @ApiNoContentResponse({ description: "Không có cookie làm mới: trình duyệt này chưa đăng nhập" })
  @ApiErrors(HttpStatus.UNAUTHORIZED)
  async refresh(@Req() req: Request, @Res() res: Response): Promise<void> {
    const held = (req.cookies as Record<string, string | undefined>)[REFRESH_COOKIE];
    if (!held) {
      res.status(HttpStatus.NO_CONTENT).end();
      return;
    }
    let claims: RefreshClaims;
    try {
      claims = await this.jwt.verifyAsync<RefreshClaims>(held, {
        secret: this.config.get("JWT_REFRESH_SECRET", { infer: true }),
        algorithms: [JWT_ALGORITHM],
      });
    } catch {
      res.clearCookie(REFRESH_COOKIE, this.cookieOptions());
      throw new UnauthorizedException("SESSION_CLOSED");
    }
    const tokens = await this.auth.rotate(claims);
    res.status(HttpStatus.OK).json(this.handOver(tokens, res));
  }

  @Post("logout")
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: "Đăng xuất trình duyệt này", description: "Các trình duyệt khác của tài khoản vẫn đăng nhập." })
  @ApiNoContentResponse({ description: "Đã đăng xuất; cookie làm mới đã xoá" })
  @ApiErrors(HttpStatus.UNAUTHORIZED)
  async logout(@CurrentViewer() viewer: Viewer, @Res({ passthrough: true }) res: Response): Promise<void> {
    await this.auth.signOut(viewer.sessionId);
    res.clearCookie(REFRESH_COOKIE, this.cookieOptions());
  }

  @Get("me")
  @ApiOperation({ summary: "Tài khoản đang gọi" })
  @ApiOkResponse({ type: MeView, description: "Email, tên và vai của người gọi" })
  @ApiErrors(HttpStatus.UNAUTHORIZED)
  me(@CurrentViewer() viewer: Viewer): Promise<MeView> {
    return this.auth.me(viewer.userId);
  }

  @Post("password")
  @HttpCode(HttpStatus.NO_CONTENT)
  @AuditedInService()
  @ApiOperation({
    summary: "Đổi mật khẩu của chính mình",
    description: "Mọi trình duyệt của tài khoản đăng xuất, kể cả trình duyệt này; đăng nhập lại bằng mật khẩu mới.",
  })
  @ApiNoContentResponse({ description: "Đã đổi; cookie làm mới đã xoá" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.UNAUTHORIZED, HttpStatus.TOO_MANY_REQUESTS)
  async changePassword(
    @Body() body: ChangePasswordDto,
    @CurrentViewer() viewer: Viewer,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.auth.changePassword(viewer.userId, body.current, body.next, req.ip);
    res.clearCookie(REFRESH_COOKIE, this.cookieOptions());
  }

  @Post("docs-pass")
  @Roles("ADMIN")
  @NotAudited()
  @ApiOperation({
    summary: "Vé dùng một lần để mở tài liệu API này trong trình duyệt",
    description: "Khi API_DOCS là admin, /api/docs trả 404 cho ai không có phiên mà vé này mở (KẾ HOẠCH §4.10).",
  })
  @ApiCreatedResponse({ type: DocsPassView, description: "Vé, sống DOCS_PASS_TTL_S giây" })
  @ApiErrors(HttpStatus.UNAUTHORIZED, HttpStatus.FORBIDDEN, HttpStatus.NOT_FOUND)
  async docsPass(@CurrentViewer() viewer: Viewer): Promise<DocsPassView> {
    if (this.config.get("API_DOCS", { infer: true }) === "off") {
      throw new NotFoundException("ROUTE_NOT_FOUND");
    }
    return this.auth.issueDocsPass(viewer.userId);
  }

  private handOver(tokens: IssuedTokens, res: Response): SessionView {
    res.cookie(REFRESH_COOKIE, tokens.refreshToken, {
      ...this.cookieOptions(),
      maxAge: ttlToMs(this.config.get("JWT_REFRESH_TTL", { infer: true })),
    });
    return { accessToken: tokens.accessToken, user: tokens.user };
  }

  private cookieOptions(): CookieOptions {
    return {
      httpOnly: true,
      secure: this.config.get("COOKIE_SECURE", { infer: true }),
      sameSite: "strict",
      path: REFRESH_PATH,
    };
  }
}
