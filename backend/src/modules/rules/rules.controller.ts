import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiParam, ApiTags } from "@nestjs/swagger";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { AuditedInService } from "../../common/decorators/audited.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import { BatchView, eachOf, IdsDto, IdsStateDto } from "../../common/dto/batch.dto.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import { CreateRuleDto, ListRulesDto, RuleDetailView, RulePageView, type RuleView, UpdateRuleDto } from "./dto/rule.dto.js";
import { RulesService } from "./rules.service.js";

const RULE_PARAM = { name: "id", description: "Mã luật", example: "7a9c1e3f-5b7d-4f9a-8c2e-4f6a8c0e2b4d" } as const;
const SCOPE_RULES =
  "USER chỉ đặt luật cho board của mình (OWNER là chính mình, DEVICE là board của mình); ALL chỉ ADMIN, ENGINEER, và luật về dữ liệu, " +
  "job (JOB_FAILED, SAMPLES_WAITING) chỉ ở ALL (SCOPE_NOT_ALLOWED). CAPTURE chỉ ADMIN (ACTION_NOT_ALLOWED). Tham số sai loại thì PARAMS_INVALID.";

@ApiTags("rules")
@ApiErrors(HttpStatus.UNAUTHORIZED)
@Controller("rules")
export class RulesController {
  constructor(private readonly rules: RulesService) {}

  @Get()
  @ApiOperation({ summary: "Các luật nhắc theo trang, mới trước: USER thấy luật của mình, ADMIN và ENGINEER thấy mọi luật", description: "Mỗi luật kèm lần bắn gần nhất." })
  @ApiOkResponse({ type: RulePageView, description: "Một trang luật và tổng số" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  list(@CurrentViewer() viewer: Viewer, @Query() query: ListRulesDto): Promise<Page<RuleView>> {
    return this.rules.list(viewer, query);
  }

  @Get(":id")
  @ApiParam(RULE_PARAM)
  @ApiOperation({ summary: "Một luật nhắc và các lần bắn gần nhất", description: "Luật của người khác trả RULE_NOT_FOUND cho USER." })
  @ApiOkResponse({ type: RuleDetailView, description: "Luật và các lần bắn" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  get(@CurrentViewer() viewer: Viewer, @Param("id", ParseUUIDPipe) id: string): Promise<RuleDetailView> {
    return this.rules.get(viewer, id);
  }

  @Post()
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Đặt một luật nhắc: phạm vi, loại kích hoạt và tham số, hành động, nguội (KẾ HOẠCH §10.11)", description: `${SCOPE_RULES} Một dòng kiểm toán rule.create.` })
  @ApiOkResponse({ type: RuleDetailView, description: "Luật vừa đặt" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.FORBIDDEN, HttpStatus.NOT_FOUND)
  create(@CurrentViewer() viewer: Viewer, @Body() body: CreateRuleDto): Promise<RuleDetailView> {
    return this.rules.create(viewer, body);
  }

  @Patch(":id")
  @ApiParam(RULE_PARAM)
  @AuditedInService()
  @ApiOperation({
    summary: "Sửa một luật: tên, bật tắt, tham số, hành động, nguội",
    description: "Chỉ người đặt luật, hay ADMIN, sửa được (RULE_NOT_YOURS). Đổi loại kích hoạt hay phạm vi là đặt luật mới. Một dòng kiểm toán rule.update.",
  })
  @ApiOkResponse({ type: RuleDetailView, description: "Luật sau khi sửa" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.FORBIDDEN, HttpStatus.NOT_FOUND)
  update(@CurrentViewer() viewer: Viewer, @Param("id", ParseUUIDPipe) id: string, @Body() body: UpdateRuleDto): Promise<RuleDetailView> {
    return this.rules.update(viewer, id, body);
  }

  @Delete(":id")
  @ApiParam(RULE_PARAM)
  @AuditedInService()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: "Xoá một luật cùng các lần bắn của nó; thông báo đã gửi vẫn còn", description: "Chỉ người đặt luật, hay ADMIN. Một dòng kiểm toán rule.delete." })
  @ApiNoContentResponse({ description: "Đã xoá" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.FORBIDDEN, HttpStatus.NOT_FOUND)
  remove(@CurrentViewer() viewer: Viewer, @Param("id", ParseUUIDPipe) id: string): Promise<void> {
    return this.rules.remove(viewer, id);
  }

  @Post("state-many")
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Bật hay tắt nhiều luật",
    description: "Chỉ luật của mình, hay mọi luật với ADMIN. Một dòng kiểm toán rule.update mỗi luật. Tối đa 500 mã một lô; mã bị từ chối nằm trong skipped kèm mã lý do (KẾ HOẠCH §10.12).",
  })
  @ApiOkResponse({ type: BatchView, description: "Số đã làm và các mã bỏ qua" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  stateMany(@Body() body: IdsStateDto, @CurrentViewer() viewer: Viewer): Promise<BatchView> {
    return eachOf(body.ids, (id) => this.rules.update(viewer, id, { active: body.active }));
  }

  @Post("delete-many")
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Xoá nhiều luật",
    description: "Chỉ luật của mình, hay mọi luật với ADMIN; thông báo đã gửi vẫn còn. Một dòng kiểm toán rule.delete mỗi luật. Tối đa 500 mã một lô; mã bị từ chối nằm trong skipped kèm mã lý do (KẾ HOẠCH §10.12).",
  })
  @ApiOkResponse({ type: BatchView, description: "Số đã làm và các mã bỏ qua" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  deleteMany(@Body() body: IdsDto, @CurrentViewer() viewer: Viewer): Promise<BatchView> {
    return eachOf(body.ids, (id) => this.rules.remove(viewer, id));
  }
}
