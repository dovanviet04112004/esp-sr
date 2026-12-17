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
      "Lần chụp có mặt ngay khi bản ghi của nó tới; ảnh hay ghi chú tới sau thì imageComing, noteComing nói còn đang tới (KẾ HOẠCH " +
      "§10.6). USER chỉ thấy lần chụp của board mình. Mỗi dòng mang đường ký có hạn tới ảnh và lời ghi chú (KẾ HOẠCH §10.14).",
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
      "Chỉ ADMIN. Lần chụp của một lượt board dẫn thì xoá cả lượt, vì danh sách hiện cả lượt là một ô. Mã ngoài phạm vi hay đã mất thì bỏ " +
      "qua và không tính. Một dòng kiểm toán capture.delete mang các mã. Lần chụp đã xoá " +
      "không hiện lại: board còn gửi bù gì của nó thì chỉ được ack, không lưu. Tệp trên thẻ của board còn nguyên.",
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
    summary: "Sửa phụ đề của một lời ghi chú: chữ và chỗ cắt của mọi câu, rồi cả bản ghi được căn lại để lấy mốc từng từ",
    description:
      "Chỉ ADMIN, ENGINEER. Gửi mọi câu theo thứ tự, số câu đổi được: tách một câu thành hai phần tử, gộp hai câu thành một. Câu hơn " +
      "hai dòng thì CUE_LINES_TOO_MANY. api gửi bản ghi và chữ mọi câu sang dịch vụ align; mỗi câu chạy từ từ đầu tới từ cuối của nó, " +
      "source thành PERSON. Chữ không khớp tiếng, hay một câu không có từ nào căn được, thì ALIGN_FAILED và không lưu gì; align không " +
      "chạy thì DEPENDENCY_DOWN; lời ghi chú chưa có chữ thì TRANSCRIPT_NOT_FOUND. Mỗi lần lưu một dòng kiểm toán transcript.edit " +
      "(KẾ HOẠCH §10.8).",
  })
  @ApiOkResponse({ type: TranscriptView, description: "Phụ đề mới với mốc từng từ" })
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
    res.setHeader("Accept-Ranges", "bytes");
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
