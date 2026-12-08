import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiParam, ApiTags } from "@nestjs/swagger";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { AuditedInService } from "../../common/decorators/audited.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import { BatchView, eachOf, IdsDto, IdsStateDto } from "../../common/dto/batch.dto.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import {
  CreateManyPhrasesDto,
  CreatePhraseDto,
  ImportedPhrasesView,
  ImportPhrasesDto,
  ListPhrasesDto,
  PhraseCountsView,
  PhrasePageView,
  PhraseView,
  UpdatePhraseDto,
} from "./dto/phrase.dto.js";
import { PhrasesService } from "./phrases.service.js";

const PHRASE_PARAM = { name: "id", description: "Mã câu", example: "4b1c2d3e-5f60-4718-9a2b-3c4d5e6f7a8b" } as const;

@ApiTags("phrases")
@ApiErrors(HttpStatus.UNAUTHORIZED, HttpStatus.FORBIDDEN)
@Roles("ADMIN", "ENGINEER")
@Controller("phrases")
export class PhrasesController {
  constructor(private readonly phrases: PhrasesService) {}

  @Get()
  @ApiOperation({ summary: "Các câu cần dạy theo trang: tìm theo chữ và mã lệnh, lọc theo loại, còn dùng và câu đánh thức", description: "Mỗi câu kèm số mẫu đã thu và số mẫu được nhận; câu WAKE_NEAR kèm câu đánh thức của nó, câu WAKE kèm số câu gần giống móc vào nó." })
  @ApiOkResponse({ type: PhrasePageView, description: "Một trang câu và tổng số" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  list(@Query() query: ListPhrasesDto): Promise<Page<PhraseView>> {
    return this.phrases.list(query);
  }

  @Get("counts")
  @ApiOperation({ summary: "Số câu theo loại và theo còn dùng, cho bộ lọc" })
  @ApiOkResponse({ type: PhraseCountsView, description: "Số đếm trên mọi câu" })
  counts(): Promise<PhraseCountsView> {
    return this.phrases.counts();
  }

  @Post()
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Thêm một câu cần dạy", description: "Hai câu cùng loại không trùng chữ: trùng thì PHRASE_TAKEN. Câu WAKE_NEAR phải kèm wakeId của một câu WAKE: thiếu thì PHRASE_WAKE_REQUIRED, không phải câu WAKE thì PHRASE_WAKE_INVALID; loại khác kèm wakeId thì VALIDATION_FAILED. Một dòng kiểm toán phrase.create." })
  @ApiOkResponse({ type: PhraseView, description: "Câu vừa thêm" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.CONFLICT)
  create(@Body() body: CreatePhraseDto, @CurrentViewer() viewer: Viewer): Promise<PhraseView> {
    return this.phrases.create(body, viewer);
  }

  @Post("import")
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Lấy mọi lệnh của một bộ lệnh làm câu lệnh",
    description: "Câu đã có cùng chữ thì giữ nguyên. Một dòng kiểm toán phrase.import trên bộ lệnh.",
  })
  @ApiOkResponse({ type: ImportedPhrasesView, description: "Số câu thêm mới và số câu đã có" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  importSet(@Body() body: ImportPhrasesDto, @CurrentViewer() viewer: Viewer): Promise<ImportedPhrasesView> {
    return this.phrases.importSet(body, viewer);
  }

  @Patch(":id")
  @ApiParam(PHRASE_PARAM)
  @AuditedInService()
  @ApiOperation({
    summary: "Sửa một câu: chữ, mã lệnh, bật tắt",
    description: "Câu đã có mẫu thì không đổi chữ được (PHRASE_HAS_SAMPLES), chỉ tắt; mẫu cũ giữ chữ được nhắc. wakeId chuyển câu WAKE_NEAR sang câu đánh thức khác, kiểm như khi thêm. Một dòng kiểm toán phrase.update.",
  })
  @ApiOkResponse({ type: PhraseView, description: "Câu sau khi sửa" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT)
  update(@Param("id", ParseUUIDPipe) id: string, @Body() body: UpdatePhraseDto, @CurrentViewer() viewer: Viewer): Promise<PhraseView> {
    return this.phrases.update(id, body, viewer);
  }

  @Delete(":id")
  @ApiParam(PHRASE_PARAM)
  @AuditedInService()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: "Xoá một câu chưa có mẫu nào", description: "Câu đã có mẫu thì PHRASE_HAS_SAMPLES: tắt nó thay vì xoá. Câu đánh thức còn câu gần giống móc vào thì PHRASE_HAS_NEAR." })
  @ApiNoContentResponse({ description: "Đã xoá" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT)
  remove(@Param("id", ParseUUIDPipe) id: string, @CurrentViewer() viewer: Viewer): Promise<void> {
    return this.phrases.remove(id, viewer);
  }

  @Post("many")
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Thêm nhiều câu cùng loại một lần",
    description: "Mỗi dòng của texts là một câu; câu đã có cùng chữ và loại thì giữ nguyên. Lô WAKE_NEAR kèm wakeId của câu đánh thức chung, kiểm như khi thêm một câu. Một dòng kiểm toán phrase.create mỗi câu mới. Tối đa 500 mã một lô; mã bị từ chối nằm trong skipped kèm mã lý do (KẾ HOẠCH §10.12).",
  })
  @ApiOkResponse({ type: ImportedPhrasesView, description: "Số câu thêm mới, số câu đã có" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  many(@Body() body: CreateManyPhrasesDto, @CurrentViewer() viewer: Viewer): Promise<ImportedPhrasesView> {
    return this.phrases.createMany(body, viewer);
  }

  @Post("state-many")
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Bật hay tắt nhiều câu",
    description: "Câu tắt không vào việc thu mới; mẫu cũ giữ nguyên. Một dòng kiểm toán phrase.update mỗi câu. Tối đa 500 mã một lô; mã bị từ chối nằm trong skipped kèm mã lý do (KẾ HOẠCH §10.12).",
  })
  @ApiOkResponse({ type: BatchView, description: "Số đã làm và các mã bỏ qua" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  stateMany(@Body() body: IdsStateDto, @CurrentViewer() viewer: Viewer): Promise<BatchView> {
    return eachOf(body.ids, (id) => this.phrases.update(id, { active: body.active }, viewer));
  }

  @Post("delete-many")
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Xoá nhiều câu chưa có mẫu",
    description: "Câu đã có mẫu không xoá được (PHRASE_HAS_SAMPLES), chỉ tắt; câu đánh thức còn câu gần giống thì PHRASE_HAS_NEAR. Một dòng kiểm toán phrase.delete mỗi câu. Tối đa 500 mã một lô; mã bị từ chối nằm trong skipped kèm mã lý do (KẾ HOẠCH §10.12).",
  })
  @ApiOkResponse({ type: BatchView, description: "Số đã làm và các mã bỏ qua" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  deleteMany(@Body() body: IdsDto, @CurrentViewer() viewer: Viewer): Promise<BatchView> {
    return eachOf(body.ids, (id) => this.phrases.remove(id, viewer));
  }
}
