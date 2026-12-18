import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Put, Query } from "@nestjs/common";
import { ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiParam, ApiTags } from "@nestjs/swagger";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { AuditedInService } from "../../common/decorators/audited.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import { BatchView, eachOf, IdsDto, IdsStateDto } from "../../common/dto/batch.dto.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import {
  AddedPhrasesView,
  CreateManyPhrasesDto,
  CreatePhraseDto,
  ListPhrasesDto,
  PhraseChoicesView,
  PhraseCountsView,
  PhrasePageView,
  PhraseView,
  UpdatePhraseDto,
} from "./dto/phrase.dto.js";
import { PassagesView, SetPassagesDto } from "./dto/passage.dto.js";
import { PassagesService } from "./passages.service.js";
import { PhrasesService } from "./phrases.service.js";

const PHRASE_PARAM = { name: "id", description: "Mã câu", example: "4b1c2d3e-5f60-4718-9a2b-3c4d5e6f7a8b" } as const;

@ApiTags("phrases")
@ApiErrors(HttpStatus.UNAUTHORIZED, HttpStatus.FORBIDDEN)
@Roles("ADMIN", "ENGINEER")
@Controller("phrases")
export class PhrasesController {
  constructor(
    private readonly phrases: PhrasesService,
    private readonly passages: PassagesService,
  ) {}

  @Get()
  @ApiOperation({ summary: "Các câu để thu theo trang: tìm theo chữ và mã lệnh, lọc theo loại, bộ lệnh, còn dùng và câu đánh thức", description: "Câu lệnh tự có ở đây theo các bộ lệnh và loại việc (KẾ HOẠCH §10.7). Mỗi câu kèm số mẫu đã thu và số mẫu được nhận; câu lệnh kèm các bộ có nó, câu WAKE_NEAR kèm câu đánh thức của nó, câu WAKE kèm số câu gần giống đang dùng." })
  @ApiOkResponse({ type: PhrasePageView, description: "Một trang câu và tổng số" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  list(@Query() query: ListPhrasesDto): Promise<Page<PhraseView>> {
    return this.phrases.list(query);
  }

  @Get("counts")
  @ApiOperation({ summary: "Số câu cần thu, và số câu của từng bộ lệnh, cho bộ lọc" })
  @ApiOkResponse({ type: PhraseCountsView, description: "Số đếm trên mọi câu" })
  counts(): Promise<PhraseCountsView> {
    return this.phrases.counts();
  }

  @Get("choices")
  @ApiOperation({
    summary: "Mọi câu chọn được khi giao thu: các từ đánh thức, rồi câu của từng bộ lệnh",
    description: "Cho trang Giao thu (KẾ HOẠCH §10.7). Câu có ở hai bộ mang cùng một mã, nên chọn ở đâu cũng là một câu.",
  })
  @ApiOkResponse({ type: PhraseChoicesView, description: "Cây câu để chọn" })
  choices(): Promise<PhraseChoicesView> {
    return this.phrases.choices();
  }

  @Get("passages")
  @ApiOperation({
    summary: "Các đoạn văn người dùng đọc khi đăng ký giọng trên trang board",
    description: "Theo thứ tự đọc (KẾ HOẠCH §10.18). Lần đầu chúng là bản của contracts/enrol/vi.json.",
  })
  @ApiOkResponse({ type: PassagesView, description: "Các đoạn đang dùng và lúc đổi lần cuối" })
  passagesNow(): Promise<PassagesView> {
    return this.passages.current();
  }

  @Put("passages")
  @AuditedInService()
  @ApiOperation({
    summary: "Đổi các đoạn văn đăng ký giọng",
    description:
      "Mỗi đoạn là một câu loại PASSAGE: đoạn giữ nguyên chữ giữ câu và mẫu của nó, đoạn bỏ đi thì tắt và giữ mẫu. api gửi các đoạn mới " +
      "xuống mọi board (down/enrol, giữ lại), board có thẻ ghi chúng ra thẻ, không cần nạp firmware (KẾ HOẠCH §10.18). Một dòng kiểm " +
      "toán phrase.passages.",
  })
  @ApiOkResponse({ type: PassagesView, description: "Các đoạn sau khi đổi" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  setPassages(@Body() body: SetPassagesDto, @CurrentViewer() viewer: Viewer): Promise<PassagesView> {
    return this.passages.replace(body.texts, viewer);
  }

  @Post()
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Thêm một câu để thu", description: "Từ đánh thức và câu gần giống thêm ở đây; câu lệnh thì thêm vào bộ lệnh, câu tự có theo. Hai câu cùng loại không trùng chữ: trùng thì PHRASE_TAKEN. Câu WAKE_NEAR phải kèm wakeId của một câu WAKE: thiếu thì PHRASE_WAKE_REQUIRED, không phải câu WAKE thì PHRASE_WAKE_INVALID; loại khác kèm wakeId thì VALIDATION_FAILED. Một dòng kiểm toán phrase.create." })
  @ApiOkResponse({ type: PhraseView, description: "Câu vừa thêm" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.CONFLICT)
  create(@Body() body: CreatePhraseDto, @CurrentViewer() viewer: Viewer): Promise<PhraseView> {
    return this.phrases.create(body, viewer);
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
  @ApiOperation({ summary: "Xoá một câu chưa có mẫu nào", description: "Câu đã có mẫu thì PHRASE_HAS_SAMPLES: tắt nó thay vì xoá. Câu đánh thức còn câu gần giống móc vào thì PHRASE_HAS_NEAR. Câu lệnh còn trong một bộ thì PHRASE_IN_SET: bỏ nó ở bộ." })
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
  @ApiOkResponse({ type: AddedPhrasesView, description: "Số câu thêm mới, số câu đã có" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  many(@Body() body: CreateManyPhrasesDto, @CurrentViewer() viewer: Viewer): Promise<AddedPhrasesView> {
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
