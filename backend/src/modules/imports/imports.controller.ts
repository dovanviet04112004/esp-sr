import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query, Req, StreamableFile } from "@nestjs/common";
import { ApiBody, ApiConsumes, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiParam, ApiTags } from "@nestjs/swagger";
import type { Request } from "express";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { AuditedInService } from "../../common/decorators/audited.decorator.js";
import { Heavy } from "../../common/decorators/heavy.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import {
  CreateImportDto,
  ImportCountsView,
  ImportDetailView,
  ImportPageView,
  ImportView,
  ListImportsDto,
  NotesCountView,
  NotesFilterDto,
  PackNotesDto,
  SampleLayoutParam,
} from "./dto/import.dto.js";
import { ImportsService } from "./imports.service.js";
import { sampleZip } from "./samples.js";

const IMPORT_PARAM = { name: "id", description: "Mã lần nhập", example: "8e1d2c3b-4a5f-4e6d-9c8b-7a6f5e4d3c2b" } as const;
const ZIP_BODY = {
  schema: { type: "string", format: "binary" },
  description: "Chính tệp zip của kho, gửi nguyên như application/zip, tối đa IMPORT_MAX_BYTES",
} as const;

/** Corpora downloaded elsewhere, imported with their source and licence and screened by a worker (KEHOACH 10.9). */
@ApiTags("imports")
@ApiErrors(HttpStatus.UNAUTHORIZED, HttpStatus.FORBIDDEN)
@Roles("ADMIN", "ENGINEER")
@Controller("imports")
export class ImportsController {
  constructor(private readonly imports: ImportsService) {}

  @Get()
  @ApiOperation({ summary: "Các lần nhập kho theo trang, mới trước: tìm theo tên, nguồn, giấy phép; lọc theo loại và trạng thái" })
  @ApiOkResponse({ type: ImportPageView, description: "Một trang lần nhập và tổng số khớp bộ lọc" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  list(@Query() query: ListImportsDto): Promise<Page<ImportView>> {
    return this.imports.list(query);
  }

  @Get("counts")
  @ApiOperation({ summary: "Số lần nhập theo loại và theo trạng thái, cho các lựa chọn của bộ lọc" })
  @ApiOkResponse({ type: ImportCountsView, description: "Số đếm trên mọi lần nhập" })
  counts(): Promise<ImportCountsView> {
    return this.imports.counts();
  }

  @Heavy()
  @Get("notes/count")
  @ApiOperation({
    summary: "Đếm lời ghi chú nhật ký mà Đóng gói ghi chú sẽ lấy theo bộ lọc của trang Nhật ký, và số bị bỏ vì chưa có chữ hay chỉ có chữ máy nghe",
    description: "Cùng bộ lọc với GET /captures (tìm, board, khoảng ngày), chỉ mục JOURNAL có lời ghi chú (KẾ HOẠCH §10.9).",
  })
  @ApiOkResponse({ type: NotesCountView, description: "Số lời ghi chú, tổng giây, số bị bỏ theo lý do và trần NOTES_PACK_MAX" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  noteCount(@Query() query: NotesFilterDto, @CurrentViewer() viewer: Viewer): Promise<NotesCountView> {
    return this.imports.noteCount(query, viewer);
  }

  @Heavy()
  @Post("notes")
  @AuditedInService()
  @ApiOperation({
    summary: "Đóng gói lời ghi chú nhật ký khớp bộ lọc thành một lần nhập kho SPEECH rồi xếp job sàng lọc như một zip tải lên",
    description:
      "api tự dựng zip: notes/<mã lần chụp>.wav đúng byte của bucket captures và metadata.tsv (file, text, speaker là mã board, " +
      "text_source), mặc định chỉ chữ người đã sửa, withAsr thì cả chữ máy nghe. Không lời ghi chú nào thì IMPORT_EMPTY, quá " +
      "NOTES_PACK_MAX hay quá 4 GiB thì NOTES_TOO_MANY, tên đã có thì IMPORT_TAKEN. Giấy phép do api ghi: dữ liệu nội bộ, " +
      "ghi chú nhật ký. Hai dòng kiểm toán import.create và import.upload.",
  })
  @ApiCreatedResponse({ type: ImportDetailView, description: "Lần nhập vừa đóng gói" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.CONFLICT, HttpStatus.PAYLOAD_TOO_LARGE)
  packNotes(@Body() body: PackNotesDto, @CurrentViewer() viewer: Viewer): Promise<ImportDetailView> {
    return this.imports.packNotes(body, viewer);
  }

  @Get("samples/:layout")
  @ApiOperation({
    summary: "Zip mẫu của một dạng kho Nhập kho nhận, để người tải lên thấy cách xếp tệp và bảng chữ",
    description:
      "Hai mẩu tiếng bíp thay tiếng người kèm chữ của chúng, đúng như layout import sẽ đọc: tsv là metadata.tsv ở gốc, hf là " +
      "train/metadata.csv của thư mục âm thanh Hugging Face, pairs là cặp .wav và .txt cùng tên như VLSP; parquet không có zip mẫu (KẾ HOẠCH §10.9).",
  })
  @ApiOkResponse({ description: "Zip lưu không nén", content: { "application/zip": { schema: { type: "string", format: "binary" } } } })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  sample(@Param() params: SampleLayoutParam): StreamableFile {
    return new StreamableFile(sampleZip(params.layout), { type: "application/zip", disposition: `attachment; filename="mau_${params.layout}.zip"` });
  }

  @Get(":id")
  @ApiParam(IMPORT_PARAM)
  @ApiOperation({
    summary: "Một lần nhập: nguồn, giấy phép, zip, job sàng lọc; khi xong thì số mẩu giữ, loại theo lý do và các mẩu bị loại đầu tiên",
    description: "Lần đầu mở sau khi job xong, api đọc bảng sàng lọc imports/<tên>/report.tsv vào lần nhập (KẾ HOẠCH §10.9).",
  })
  @ApiOkResponse({ type: ImportDetailView, description: "Lần nhập" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  get(@Param("id", ParseUUIDPipe) id: string): Promise<ImportDetailView> {
    return this.imports.get(id);
  }

  @Post()
  @AuditedInService()
  @ApiOperation({
    summary: "Ghi một lần nhập kho: tên thư mục, loại, nguồn, giấy phép và cách đưa lên",
    description:
      "SERVER: thư mục đã chép sẵn vào raw/import/<tên>/ của máy chủ, job import-screen xếp ngay. UPLOAD: lần nhập chờ zip ở " +
      "POST /imports/:id/zip. Tên đã có thì IMPORT_TAKEN. Không máy nào đang chạy import-screen thì lần nhập ở UNQUEUED, xếp lại sau " +
      "bằng POST /imports/:id/screen. Một dòng kiểm toán import.create.",
  })
  @ApiCreatedResponse({ type: ImportDetailView, description: "Lần nhập vừa ghi" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.CONFLICT)
  create(@Body() body: CreateImportDto, @CurrentViewer() viewer: Viewer): Promise<ImportDetailView> {
    return this.imports.create(body, viewer);
  }

  @Post(":id/zip")
  @ApiParam(IMPORT_PARAM)
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiConsumes("application/zip")
  @ApiBody(ZIP_BODY)
  @ApiOperation({
    summary: "Tải zip của một lần nhập UPLOAD lên, rồi xếp job sàng lọc",
    description:
      "Thân request đi thẳng sang bucket imports theo dòng, không giữ cả tệp trong bộ nhớ; quá IMPORT_MAX_BYTES thì BODY_TOO_LARGE. " +
      "Rồi api đọc mục lục của zip: không phải zip thì IMPORT_NOT_ZIP; đường tuyệt đối, .., liên kết, mục mã hoá hay tổng cỡ khi giải quá " +
      "IMPORT_MAX_BYTES thì IMPORT_UNSAFE; không có tệp .wav, .flac, .mp3 nào thì IMPORT_EMPTY. Zip bị từ chối không để lại gì. Lần nhập " +
      "SERVER thì IMPORT_NOT_UPLOAD, đã có zip thì IMPORT_HAS_ZIP, không có thì IMPORT_NOT_FOUND. Một dòng kiểm toán import.upload.",
  })
  @ApiOkResponse({ type: ImportDetailView, description: "Lần nhập với zip đã nhận" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT, HttpStatus.PAYLOAD_TOO_LARGE, HttpStatus.SERVICE_UNAVAILABLE)
  upload(@Param("id", ParseUUIDPipe) id: string, @Req() req: Request, @CurrentViewer() viewer: Viewer): Promise<ImportDetailView> {
    const declared = req.headers["content-length"];
    return this.imports.upload(id, req, declared === undefined ? null : Number(declared), viewer);
  }

  @Post(":id/screen")
  @ApiParam(IMPORT_PARAM)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Xếp lại job sàng lọc của một lần nhập chưa có job, hay có job trước hỏng hoặc bị huỷ",
    description: "Còn chờ zip thì IMPORT_NO_ZIP, job đang chờ hay chạy thì IMPORT_SCREENING, không máy nào chạy import-screen thì GOAL_UNAVAILABLE.",
  })
  @ApiOkResponse({ type: ImportDetailView, description: "Lần nhập với job mới" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT)
  screen(@Param("id", ParseUUIDPipe) id: string, @CurrentViewer() viewer: Viewer): Promise<ImportDetailView> {
    return this.imports.screen(id, viewer);
  }
}
