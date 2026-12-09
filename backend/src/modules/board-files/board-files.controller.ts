import { Controller, Get, HttpStatus, Param, ParseUUIDPipe, Query, Res, StreamableFile } from "@nestjs/common";
import { ApiOkResponse, ApiOperation, ApiParam, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { Public } from "../../common/decorators/public.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { BoardFilesService } from "./board-files.service.js";
import { BoardFileMediaDto, BoardFilesPageView, BoardFilesQueryDto } from "./dto/board-file.dto.js";

const BINARY = { schema: { type: "string", format: "binary" } };

@ApiTags("devices")
@ApiErrors(HttpStatus.UNAUTHORIZED)
@Controller()
export class BoardFilesController {
  constructor(private readonly files: BoardFilesService) {}

  @Get("devices/:deviceId/files")
  @Roles("ADMIN", "ENGINEER")
  @ApiParam({ name: "deviceId", description: "Mã board", example: "sr-30eda01e4630" })
  @ApiOperation({
    summary: "File board gửi từ thẻ nhớ: nhật ký thô định vị NAV và vết đi TRACK, mới nhất trước",
    description:
      "Chỉ quản trị và kỹ sư: nhật ký thô mang vết vị trí của người đội mũ. Mỗi file có đường tải ký có hạn. Board không có trong sổ trả " +
      "DEVICE_NOT_FOUND (KẾ HOẠCH §3.20).",
  })
  @ApiOkResponse({ type: BoardFilesPageView, description: "Một trang file" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.FORBIDDEN, HttpStatus.NOT_FOUND)
  list(@Param("deviceId") deviceId: string, @Query() query: BoardFilesQueryDto): Promise<BoardFilesPageView> {
    return this.files.list(deviceId, query);
  }

  @Get("board-files/:id/content")
  @Public()
  @ApiParam({ name: "id", description: "Mã file", example: "5b1f2c3d-4e5f-4a6b-8c9d-0e1f2a3b4c5d" })
  @ApiOperation({
    summary: "Tải một file board gửi từ thẻ nhớ, qua đường ký có hạn",
    description: "Đường lấy từ link của danh sách file, không cần token: chữ ký và hạn thay cho đăng nhập. Hết hạn hay chữ ký sai trả BOARD_FILE_NOT_FOUND.",
  })
  @ApiOkResponse({ description: "Cả file", content: { "application/octet-stream": BINARY } })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.SERVICE_UNAVAILABLE)
  async content(
    @Param("id", new ParseUUIDPipe()) id: string,
    @Query() query: BoardFileMediaDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const media = await this.files.open(id, query.exp, query.sig);
    // A file under an id never changes, so the browser keeps it for as long as the link lives.
    res.setHeader("Cache-Control", `private, max-age=${media.keepS}, immutable`);
    res.setHeader("ETag", `"${media.sha256}"`);
    return new StreamableFile(media.stream, {
      type: "application/octet-stream",
      length: media.bytes,
      disposition: `attachment; filename="${media.name}"`,
    });
  }
}
