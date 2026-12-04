import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query, Res, StreamableFile } from "@nestjs/common";
import { ApiOkResponse, ApiOperation, ApiParam, ApiResponse, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { AuditedInService } from "../../common/decorators/audited.decorator.js";
import { Public } from "../../common/decorators/public.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import {
  ListSamplesDto,
  ReviewedSamplesView,
  ReviewSamplesDto,
  SampleCountsView,
  SampleFilterDto,
  SampleMediaDto,
  SamplePageView,
  SampleView,
} from "./dto/sample.dto.js";
import { SamplesService } from "./samples.service.js";

const SAMPLE_PARAM = { name: "id", description: "Mã mẫu", example: "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a" } as const;
const BINARY = { schema: { type: "string", format: "binary" } } as const;

@ApiTags("samples")
@Controller("samples")
export class SamplesController {
  constructor(private readonly samples: SamplesService) {}

  @Get()
  @Roles("ADMIN", "ENGINEER")
  @ApiOperation({
    summary: "Mẫu đã thu theo trang, mới trước: tìm theo câu và người nói, lọc theo trạng thái, kiểu đọc, nguồn, phiên",
    description: "Mỗi mẫu kèm chữ máy nghe, CER và đường ký có hạn tới tệp WAV (KẾ HOẠCH §10.8).",
  })
  @ApiOkResponse({ type: SamplePageView, description: "Một trang mẫu và tổng số" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.UNAUTHORIZED, HttpStatus.FORBIDDEN)
  list(@Query() query: ListSamplesDto): Promise<Page<SampleView>> {
    return this.samples.list(query);
  }

  @Get("counts")
  @Roles("ADMIN", "ENGINEER")
  @ApiOperation({
    summary: "Số mẫu theo trạng thái trong các bộ lọc khác, và hai ngưỡng CER đang dùng",
    description: "Cho bộ lọc trạng thái và tab Chờ duyệt; ngưỡng là SAMPLE_ACCEPT_CER, SAMPLE_REJECT_CER của api.",
  })
  @ApiOkResponse({ type: SampleCountsView, description: "Số đếm và ngưỡng" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.UNAUTHORIZED, HttpStatus.FORBIDDEN)
  counts(@Query() query: SampleFilterDto): Promise<SampleCountsView> {
    return this.samples.counts(query);
  }

  @Post("review")
  @Roles("ADMIN", "ENGINEER")
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Nhận hay bỏ một lô mẫu sau khi nghe",
    description:
      "Mẫu còn chờ kiểm thì bỏ qua. Nhận thì chữ của mẫu là câu mẫu, căn lại bằng align; bỏ thì lý do PERSON. Một dòng kiểm toán " +
      "sample.review mang các mã.",
  })
  @ApiOkResponse({ type: ReviewedSamplesView, description: "Số mẫu đã đổi trạng thái" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.UNAUTHORIZED, HttpStatus.FORBIDDEN)
  review(@Body() body: ReviewSamplesDto, @CurrentViewer() viewer: Viewer): Promise<ReviewedSamplesView> {
    return this.samples.review(body, viewer);
  }

  @Get(":id")
  @Roles("ADMIN", "ENGINEER")
  @ApiParam(SAMPLE_PARAM)
  @ApiOperation({ summary: "Một mẫu: người nói, câu, kiểu đọc, kết quả kiểm và chữ có mốc giây" })
  @ApiOkResponse({ type: SampleView, description: "Mẫu" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.UNAUTHORIZED, HttpStatus.FORBIDDEN, HttpStatus.NOT_FOUND)
  get(@Param("id", ParseUUIDPipe) id: string): Promise<SampleView> {
    return this.samples.get(id);
  }

  @Get(":id/audio")
  @Public()
  @ApiParam(SAMPLE_PARAM)
  @ApiOperation({
    summary: "Tệp WAV của một mẫu, qua đường ký có hạn",
    description: "Đường lấy từ audioLink; nhận Range để trình duyệt tua. PCM 16 kHz, một kênh, 16 bit.",
  })
  @ApiOkResponse({ description: "Cả tệp", content: { "audio/wav": BINARY } })
  @ApiResponse({ status: HttpStatus.PARTIAL_CONTENT, description: "Đoạn byte Range hỏi", content: { "audio/wav": BINARY } })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.SERVICE_UNAVAILABLE)
  async audio(
    @Param("id", ParseUUIDPipe) id: string,
    @Query() query: SampleMediaDto,
    @Headers("range") range: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const media = await this.samples.open(id, query.exp, query.sig, range);
    const length = media.range ? media.range.end - media.range.start + 1 : media.bytes;
    res.status(media.range ? HttpStatus.PARTIAL_CONTENT : HttpStatus.OK);
    res.setHeader("Accept-Ranges", "bytes");
    // A sample's file never changes, so the browser keeps it for as long as the link lives.
    res.setHeader("Cache-Control", `private, max-age=${media.keepS}, immutable`);
    res.setHeader("ETag", `"${media.sha256}"`);
    if (media.range) {
      res.setHeader("Content-Range", `bytes ${media.range.start}-${media.range.end}/${media.bytes}`);
    }
    return new StreamableFile(media.stream, { type: "audio/wav", length, disposition: `inline; filename="${id}.wav"` });
  }
}
