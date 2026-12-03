import { Controller, Get, HttpStatus, Query } from "@nestjs/common";
import { ApiOkResponse, ApiOperation, ApiTags } from "@nestjs/swagger";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { AuditService } from "./audit.service.js";
import { AuditPageView, AuditQueryDto } from "./dto/audit.dto.js";

@ApiTags("audit")
@Roles("ADMIN")
@ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.UNAUTHORIZED, HttpStatus.FORBIDDEN)
@Controller("audit")
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  @ApiOperation({
    summary: "Nhật ký ai đã làm gì, mới nhất trước",
    description: "Mỗi lần ghi thành công để lại một dòng; một lần sửa ghi giá trị trước và sau của từng trường đã đổi.",
  })
  @ApiOkResponse({ type: AuditPageView, description: "Một trang nhật ký" })
  list(@Query() query: AuditQueryDto): Promise<AuditPageView> {
    return this.audit.list(query);
  }
}
