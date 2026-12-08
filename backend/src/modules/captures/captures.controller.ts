import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, Post, Put, Query, Res, StreamableFile } from "@nestjs/common";
import { ApiOkResponse, ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { AuditedInService } from "../../common/decorators/audited.decorator.js";
import { Public } from "../../common/decorators/public.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import { CapturesService, type CaptureFile } from "./captures.service.js";
import { TranscribeService } from "./transcribe.service.js";
import {
  CaptureCountsView,
  CaptureDetailView,
  CaptureFilterDto,
  CaptureMediaDto,
  CapturePageView,
  CaptureView,
  DeleteCapturesDto,
  DeletedCapturesView,
  EditTranscriptDto,
  ListCapturesDto,
  TranscriptView,
} from "./dto/capture.dto.js";

const BINARY = { schema: { type: "string", format: "binary" } } as const;

@ApiTags("captures")
@Controller("captures")
export class CapturesController {
  constructor(
    private readonly captures: CapturesService,
    private readonly transcribe: TranscribeService,
  ) {}

  @Get()
  @ApiOperation({
    summary: "Lần chụp của board C theo trang, mới trước: tìm, lọc theo board, loại, lớp nhận diện và ngày",
    description:
      "Chỉ có lần chụp đã đủ mọi phần bản ghi khai. USER chỉ thấy lần chụp của board mình. Mỗi dòng mang đường ký có hạn tới ảnh và " +
      "lời ghi chú (KẾ HOẠCH §10.14).",
  })
  @ApiOkResponse({ type: CapturePageView, description: "Một trang lần chụp, tổng số khớp và con trỏ trang sau" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.UNAUTHORIZED)
  list(@Query() query: ListCapturesDto, @CurrentViewer() viewer: Viewer): Promise<Page<CaptureView>> {
    return this.captures.list(viewer, query);
  }

  @Get("counts")
  @ApiOperation({
    summary: "Tổng của tập đang lọc, số lần chụp theo từng lựa chọn của bộ lọc, và board còn gửi bù",
    description: "Số của một bộ lọc tính theo các bộ lọc còn lại, không theo chính nó, để mỗi lựa chọn nói chọn nó thì được bao nhiêu.",
  })
  @ApiOkResponse({ type: CaptureCountsView, description: "Số đếm trong phạm vi người gọi được thấy" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.UNAUTHORIZED)
  counts(@Query() query: CaptureFilterDto, @CurrentViewer() viewer: Viewer): Promise<CaptureCountsView> {
    return this.captures.counts(viewer, query);
  }

  @Post("delete")
  @Roles("ADMIN")
  @HttpCode(HttpStatus.OK)
  @AuditedInService()
  @ApiOperation({
    summary: "Xoá hẳn một lô lần chụp: dòng, khung nhận diện, phần đã tới và tệp ảnh, lời ghi chú",
    description:
      "Chỉ ADMIN. Mã ngoài phạm vi hay đã mất thì bỏ qua và không tính. Một dòng kiểm toán capture.delete mang các mã. Board không " +
      "gửi lại vì mỗi lần chụp đã được ack; tệp trên thẻ của board còn nguyên.",
  })
  @ApiOkResponse({ type: DeletedCapturesView, description: "Số lần chụp đã xoá" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.UNAUTHORIZED, HttpStatus.FORBIDDEN)
  remove(@Body() body: DeleteCapturesDto, @CurrentViewer() viewer: Viewer): Promise<DeletedCapturesView> {
    return this.captures.remove(viewer, body.ids);
  }

  @Get(":id")
  @ApiOperation({
    summary: "Một lần chụp: ảnh, khung, lời ghi chú và số đo cảm biến lúc chụp",
    description: "USER chỉ mở được lần chụp của board mình; lần chụp khác trả CAPTURE_NOT_FOUND như không tồn tại.",
  })
  @ApiOkResponse({ type: CaptureDetailView, description: "Lần chụp và đường ký tới ảnh, lời ghi chú của nó" })
  @ApiErrors(HttpStatus.UNAUTHORIZED, HttpStatus.NOT_FOUND)
  detail(@Param("id") id: string, @CurrentViewer() viewer: Viewer): Promise<CaptureDetailView> {
    return this.captures.detail(viewer, id);
  }

  @Put(":id/transcript")
  @Roles("ADMIN", "ENGINEER")
  @AuditedInService()
  @ApiOperation({
    summary: "Sửa phụ đề của một lời ghi chú: chữ đúng của từng dòng, rồi cả bản ghi được căn lại để lấy mốc từng từ",
    description:
      "Chỉ ADMIN, ENGINEER. Gửi đủ số dòng của bản chữ, theo thứ tự; số dòng khác thì TRANSCRIPT_LINES_MISMATCH. api gửi bản ghi và chữ " +
      "mọi dòng sang dịch vụ align, mốc mới thay mốc cũ, source thành PERSON. Chữ không khớp tiếng thì ALIGN_FAILED và không lưu gì; " +
      "align không chạy thì DEPENDENCY_DOWN. Mỗi lần lưu một dòng kiểm toán transcript.edit (KẾ HOẠCH §10.8).",
  })
  @ApiOkResponse({ type: TranscriptView, description: "Bản chữ mới với mốc từng từ" })
  @ApiErrors(
    HttpStatus.BAD_REQUEST,
    HttpStatus.UNAUTHORIZED,
    HttpStatus.FORBIDDEN,
    HttpStatus.NOT_FOUND,
    HttpStatus.UNPROCESSABLE_ENTITY,
    HttpStatus.SERVICE_UNAVAILABLE,
  )
  editTranscript(@Param("id") id: string, @Body() body: EditTranscriptDto, @CurrentViewer() viewer: Viewer): Promise<TranscriptView> {
    return this.transcribe.edit(viewer, id, body.texts);
  }

  @Get(":id/image")
  @Public()
  @ApiOperation({
    summary: "Ảnh đầy đủ của một lần chụp, qua đường ký có hạn",
    description:
      "Đường lấy từ imageLink, không cần token: chữ ký và hạn thay cho đăng nhập. Hết hạn hay chữ ký sai trả CAPTURE_NOT_FOUND. " +
      "Nhận Range một đoạn byte. Ảnh mang cờ EXIF xoay, trình duyệt tự dựng đứng.",
  })
  @ApiOkResponse({ description: "Cả ảnh JPEG", content: { "image/jpeg": BINARY } })
  @ApiResponse({ status: HttpStatus.PARTIAL_CONTENT, description: "Đoạn byte Range hỏi", content: { "image/jpeg": BINARY } })
  @ApiErrors(HttpStatus.NOT_FOUND, HttpStatus.SERVICE_UNAVAILABLE)
  image(
    @Param("id") id: string,
    @Query() query: CaptureMediaDto,
    @Headers("range") range: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    return this.send(id, "image", query, range, res);
  }

  @Get(":id/thumb")
  @Public()
  @ApiOperation({
    summary: "Ảnh nhỏ của một lần chụp cho ô lưới, qua đường ký có hạn",
    description:
      "Đường lấy từ thumbLink, không cần token, như ảnh đầy đủ. Ảnh đã dựng đứng theo cờ EXIF, cạnh dài nhất CAPTURE_THUMB_PX; " +
      "dựng lần đầu có người xem rồi giữ lại. Tệp không đọc được như ảnh thì trả nguyên tệp. Không nhận Range.",
  })
  @ApiOkResponse({ description: "Ảnh nhỏ JPEG", content: { "image/jpeg": BINARY } })
  @ApiErrors(HttpStatus.NOT_FOUND, HttpStatus.SERVICE_UNAVAILABLE)
  thumb(@Param("id") id: string, @Query() query: CaptureMediaDto, @Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    return this.send(id, "thumb", query, undefined, res);
  }

  @Get(":id/note")
  @Public()
  @ApiOperation({
    summary: "Lời ghi chú WAV của một mục nhật ký, qua đường ký có hạn",
    description: "Như ảnh: đường lấy từ noteLink, nhận Range để trình duyệt tua. PCM 16 kHz, một kênh, 16 bit.",
  })
  @ApiOkResponse({ description: "Cả lời ghi chú", content: { "audio/wav": BINARY } })
  @ApiResponse({ status: HttpStatus.PARTIAL_CONTENT, description: "Đoạn byte Range hỏi", content: { "audio/wav": BINARY } })
  @ApiErrors(HttpStatus.NOT_FOUND, HttpStatus.SERVICE_UNAVAILABLE)
  note(
    @Param("id") id: string,
    @Query() query: CaptureMediaDto,
    @Headers("range") range: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    return this.send(id, "note", query, range, res);
  }

  private async send(id: string, file: CaptureFile, query: CaptureMediaDto, range: string | undefined, res: Response): Promise<StreamableFile> {
    const media = await this.captures.open(id, file, query.exp, query.sig, range);
    const length = media.range ? media.range.end - media.range.start + 1 : media.bytes;
    res.status(media.range ? HttpStatus.PARTIAL_CONTENT : HttpStatus.OK);
    res.setHeader("Accept-Ranges", file === "thumb" ? "none" : "bytes");
    // The file under an id never changes, so the browser keeps it for as long as the link lives.
    res.setHeader("Cache-Control", `private, max-age=${media.keepS}, immutable`);
    if (media.sha256) {
      res.setHeader("ETag", `"${media.sha256}"`);
    }
    if (media.range) {
      res.setHeader("Content-Range", `bytes ${media.range.start}-${media.range.end}/${media.bytes}`);
    }
    return new StreamableFile(media.stream, { type: media.type, length, disposition: `inline; filename="${media.name}"` });
  }
}
