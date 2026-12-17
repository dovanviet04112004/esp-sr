import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  Res,
  StreamableFile,
} from "@nestjs/common";
import { ApiBody, ApiConsumes, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiParam, ApiTags } from "@nestjs/swagger";
import type { Request, Response } from "express";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { AuditedInService, NotAudited } from "../../common/decorators/audited.decorator.js";
import { Public } from "../../common/decorators/public.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import { CLIP_MAX_BYTES } from "../../common/generated/journal.js";
import { VoiceClaimDto, VoiceFailedDto, VoiceJobView, VoiceMediaDto, VoiceStandingView } from "./dto/voice.dto.js";
import { ForVoiceWorker } from "./voice-worker.guard.js";
import { VoicesService } from "./voices.service.js";
import { WAV } from "./wav.js";

const LINE_PARAM = { name: "id", description: "Mã câu", example: "0b8f1c3e-7d2a-4f6b-9a1e-3c5d7e9f1a2b" } as const;
const BINARY = { schema: { type: "string", format: "binary" } } as const;

// Read here rather than by a parser, so a body past the cap is never held whole; one past it reads as no clip.
async function readCapped(req: Request, cap: number): Promise<Buffer> {
  const parts: Buffer[] = [];
  let length = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    length += chunk.length;
    if (length <= cap) {
      parts.push(chunk);
    }
  }
  return length > cap ? Buffer.alloc(0) : Buffer.concat(parts);
}

/** The voice container's doors, and a person's ear on a finished clip (KEHOACH 10.17). */
@ApiTags("voices")
@Controller("voices")
export class VoicesController {
  constructor(private readonly voices: VoicesService) {}

  @Post("claim")
  @ForVoiceWorker()
  @NotAudited()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Máy đọc giọng nhận một câu chưa có giọng",
    description: "Dành cho container voice/, mở bằng VOICE_WORKER_TOKEN. Câu nhận quá 10 phút mà chưa nộp thì giao lại (KẾ HOẠCH §10.17).",
  })
  @ApiOkResponse({ type: VoiceJobView, description: "Câu phải đọc" })
  @ApiNoContentResponse({ description: "Không câu nào đang chờ" })
  @ApiErrors(HttpStatus.UNAUTHORIZED, HttpStatus.FORBIDDEN)
  async claim(@Res({ passthrough: true }) res: Response): Promise<VoiceJobView | undefined> {
    const job = await this.voices.claim();
    if (!job) {
      res.status(HttpStatus.NO_CONTENT);
      return undefined;
    }
    return job;
  }

  @Put(":id")
  @ForVoiceWorker()
  @AuditedInService()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiParam(LINE_PARAM)
  @ApiConsumes(WAV)
  @ApiBody({ ...BINARY, description: "WAV PCM 16 kHz, 16 bit, một kênh, tối đa 256 KiB" })
  @ApiOperation({
    summary: "Nộp giọng của một câu đã nhận",
    description:
      "Service asr nghe lại bản nộp: sai một chữ là VOICE_MISHEARD kèm heard, máy đọc giọng nộp bản kế. asr không chạy thì DEPENDENCY_DOWN, " +
      "chưa tính là hỏng. Mã lần nhận cũ thì VOICE_CLAIM_STALE.",
  })
  @ApiNoContentResponse({ description: "Đã giữ; khi câu cuối của bộ việc có giọng, api tự gửi lại bộ cho các board đang dùng" })
  @ApiErrors(
    HttpStatus.BAD_REQUEST,
    HttpStatus.UNAUTHORIZED,
    HttpStatus.FORBIDDEN,
    HttpStatus.CONFLICT,
    HttpStatus.UNPROCESSABLE_ENTITY,
    HttpStatus.SERVICE_UNAVAILABLE,
  )
  async deliver(@Param("id", ParseUUIDPipe) id: string, @Query() claim: VoiceClaimDto, @Req() req: Request): Promise<void> {
    await this.voices.deliver(id, claim.claimId, await readCapped(req, CLIP_MAX_BYTES));
  }

  @Post(":id/failed")
  @ForVoiceWorker()
  @NotAudited()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiParam(LINE_PARAM)
  @ApiOperation({ summary: "Báo một câu đã nhận mà không bản nào dùng được", description: "Hỏng ba lần thì câu là FAILED và chờ người sửa chữ." })
  @ApiNoContentResponse({ description: "Đã đếm" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.UNAUTHORIZED, HttpStatus.FORBIDDEN, HttpStatus.CONFLICT)
  fail(@Param("id", ParseUUIDPipe) id: string, @Body() body: VoiceFailedDto): Promise<void> {
    return this.voices.fail(id, body.claimId, body.reason);
  }

  @Post(":id/again")
  @Roles("ADMIN", "ENGINEER")
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiParam(LINE_PARAM)
  @ApiOperation({
    summary: "Bảo máy đọc lại một câu, khi chữ đúng mà nghe chưa ưng",
    description: "Lần này dùng các seed chưa lần nào dùng; bản cũ vẫn phát tới khi có bản mới, rồi bộ việc tự gửi lại cho các board đang dùng. Câu đang chờ thì giữ nguyên.",
  })
  @ApiOkResponse({ type: VoiceStandingView, description: "Câu đang chờ đọc lại" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.UNAUTHORIZED, HttpStatus.FORBIDDEN, HttpStatus.NOT_FOUND)
  again(@Param("id", ParseUUIDPipe) id: string, @CurrentViewer() viewer: Viewer): Promise<VoiceStandingView> {
    return this.voices.again(id, viewer);
  }

  @Get(":id/audio")
  @Public()
  @ApiParam(LINE_PARAM)
  @ApiOperation({
    summary: "Nghe thử giọng của một câu, qua đường ký có hạn",
    description: "Đường lấy từ link của câu trong các trang Loại việc, không cần token. Hết hạn hay chữ ký sai trả VOICE_NOT_FOUND.",
  })
  @ApiOkResponse({ description: "Cả đoạn giọng", content: { [WAV]: BINARY } })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.SERVICE_UNAVAILABLE)
  async audio(@Param("id", ParseUUIDPipe) id: string, @Query() query: VoiceMediaDto, @Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    const clip = await this.voices.open(id, query.exp, query.sig);
    res.setHeader("Cache-Control", `private, max-age=${clip.keepS}, immutable`);
    return new StreamableFile(clip.stream, { type: WAV, length: clip.bytes, disposition: "inline" });
  }
}
