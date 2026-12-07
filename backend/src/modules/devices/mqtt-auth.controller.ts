import { Body, Controller, HttpCode, HttpStatus, NotFoundException, Post, Req } from "@nestjs/common";
import { ApiOkResponse, ApiOperation, ApiTags } from "@nestjs/swagger";
import type { Request } from "express";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { NotAudited } from "../../common/decorators/audited.decorator.js";
import { Public } from "../../common/decorators/public.decorator.js";
import { BoardTickets } from "./board-tickets.service.js";
import { BrokerLoginDto, BrokerVerdictView } from "./dto/device.dto.js";

/** EMQX asking about a board's login from inside compose; Traefik never routes here (KEHOACH 10.6). */
@ApiTags("devices")
@Controller("mqtt")
export class MqttAuthController {
  constructor(private readonly tickets: BoardTickets) {}

  @Post("auth")
  @Public()
  @NotAudited()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "EMQX hỏi một lần đăng nhập broker có được vào không",
    description:
      "Chỉ EMQX trong mạng compose gọi; yêu cầu đi qua Traefik (có X-Forwarded-For) nhận 404. allow khi vé của board đúng chữ ký, còn hạn, " +
      "đúng board ACTIVE, hay khi mã lô mở cho board chưa từng nối bằng vé; deny khi vé sai, client ID khác username, hay mã lô cho board " +
      "đã có vé; ignore cho mọi tên không phải deviceId và mật khẩu không phải vé hay mã lô, để bảng nội bộ của EMQX trả lời (KẾ HOẠCH §10.6).",
  })
  @ApiOkResponse({ type: BrokerVerdictView, description: "EMQX đọc result; bị từ chối là deny, không phải mã lỗi HTTP" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  async check(@Body() body: BrokerLoginDto, @Req() req: Request): Promise<BrokerVerdictView> {
    // Traefik always adds this header, and the question is the broker's alone.
    if (req.headers["x-forwarded-for"] !== undefined) {
      throw new NotFoundException();
    }
    return { result: await this.tickets.judge(body.username, body.password, body.clientid) };
  }
}
