import { Controller, Get, HttpStatus, Param, ParseUUIDPipe, Post, Query, Req, Res } from "@nestjs/common";
import { ApiBody, ApiConsumes, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiParam, ApiTags } from "@nestjs/swagger";
import type { Request, Response } from "express";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { AuditedInService } from "../../common/decorators/audited.decorator.js";
import { CurrentPublisher, ForPublishers } from "../../common/decorators/publisher.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import {
  ListReleasesDto,
  PublishReleaseDto,
  ReleaseCountsView,
  ReleasePageView,
  ReleasePublishView,
  ReleaseRowView,
  ReleaseView,
} from "./dto/release.dto.js";
import { ReleasesService } from "./releases.service.js";

const RELEASE_PARAM = { name: "id", description: "Mã bản phát hành", example: "3c1e9f2a-5b7d-4e8f-a1b2-c3d4e5f6a7b8" } as const;
const IMAGE_BODY = {
  schema: { type: "string", format: "binary" },
  description: "Chính tệp ảnh, gửi nguyên như application/octet-stream, tối đa RELEASE_MAX_BYTES",
} as const;
const CHECKS =
  "FIRMWARE phải là ảnh app ESP-IDF có esp_app_desc_t (RELEASE_NOT_APP_IMAGE), dựng cho đúng chip khai (RELEASE_WRONG_CHIP), " +
  "phiên bản dạng MAJOR.MINOR.PATCH (RELEASE_VERSION_INVALID). MODELS phải mở đầu bằng header SRMD (RELEASE_NOT_MODELS_IMAGE); " +
  "phiên bản của nó là img-<crc32 của header 1 KB>, chip là chip máy khai vì header khuôn 12 không ghi chip. " +
  "Đoạn nào bị cắt hay không khớp mã băm tệp tự ghi thì RELEASE_IMAGE_CORRUPT; tệp quá RELEASE_MAX_BYTES thì BODY_TOO_LARGE.";

/** What people do with releases: read them; only machines send them (KEHOACH 10.10, 10.12). */
@ApiTags("releases")
@ApiErrors(HttpStatus.UNAUTHORIZED, HttpStatus.FORBIDDEN)
@Roles("ADMIN", "ENGINEER")
@Controller("releases")
export class ReleasesController {
  constructor(private readonly releases: ReleasesService) {}

  @Get()
  @ApiOperation({
    summary: "Bản phát hành theo trang, mới nhất trước: tìm theo phiên bản, board, máy, run, ghi chú, đầu sha256 hay commit; lọc theo loại và chip",
  })
  @ApiOkResponse({ type: ReleasePageView, description: "Một trang bản phát hành và tổng số khớp bộ lọc" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  list(@Query() query: ListReleasesDto): Promise<Page<ReleaseRowView>> {
    return this.releases.list(query);
  }

  @Get("counts")
  @ApiOperation({ summary: "Số bản phát hành theo loại và theo chip, cho các lựa chọn của bộ lọc" })
  @ApiOkResponse({ type: ReleaseCountsView, description: "Số đếm trên mọi bản phát hành" })
  counts(): Promise<ReleaseCountsView> {
    return this.releases.counts();
  }

  @Get(":id")
  @ApiParam(RELEASE_PARAM)
  @ApiOperation({ summary: "Một bản phát hành: loại, chip, board, phiên bản, sha256, nguồn và nội dung đọc từ header của tệp" })
  @ApiOkResponse({ type: ReleaseView, description: "Bản phát hành" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  get(@Param("id", ParseUUIDPipe) id: string): Promise<ReleaseView> {
    return this.releases.get(id);
  }
}

/** What machines do with releases: send one, as a training chain's release step and make release do (KEHOACH 10.10). */
@ApiTags("releases")
@Controller("releases")
export class ReleasesPublishController {
  constructor(private readonly releases: ReleasesService) {}

  @Post()
  @ForPublishers()
  @AuditedInService()
  @ApiConsumes("application/octet-stream")
  @ApiBody(IMAGE_BODY)
  @ApiOperation({
    summary: "Máy gửi một bản phát hành: kiểm tệp, cất vào MinIO, ghi sổ dưới tên máy",
    description:
      "Vé máy ở header Authorization: Bearer; thiếu, lạ hay là token đăng nhập của người thì PUBLISH_TOKEN_REJECTED, api chưa khai máy nào " +
      `thì PUBLISHING_OFF. ${CHECKS} Phiên bản khai khác phiên bản đọc từ tệp thì RELEASE_VERSION_MISMATCH; minFwVersion chỉ đi với MODELS và VISION. ` +
      "Cùng tệp (sha256) đã là bản của đích (loại, chip, board) này thì trả bản ấy với existing true và nối lượt huấn luyện kèm theo; " +
      "đích ấy đã có tệp khác ở phiên bản này thì RELEASE_VERSION_TAKEN. Lượt huấn luyện không có thì CHAIN_NOT_FOUND, ghim vào máy khác " +
      "thì CHAIN_OTHER_MACHINE. MinIO không nhận tệp thì DEPENDENCY_DOWN.",
  })
  @ApiCreatedResponse({ type: ReleasePublishView, description: "Bản mới, existing là false" })
  @ApiOkResponse({ type: ReleasePublishView, description: "Đúng tệp ấy đã là bản của đích này: bản đã có, existing là true" })
  @ApiErrors(
    HttpStatus.BAD_REQUEST,
    HttpStatus.UNAUTHORIZED,
    HttpStatus.FORBIDDEN,
    HttpStatus.NOT_FOUND,
    HttpStatus.CONFLICT,
    HttpStatus.PAYLOAD_TOO_LARGE,
    HttpStatus.SERVICE_UNAVAILABLE,
  )
  async publish(
    @Query() query: PublishReleaseDto,
    @Req() req: Request,
    @CurrentPublisher() machine: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ReleasePublishView> {
    const sent = await this.releases.publish(query, req, machine);
    if (sent.existing) {
      res.status(HttpStatus.OK);
    }
    return sent;
  }
}
