import { Controller, Get, HttpStatus, Post, Query, Req } from "@nestjs/common";
import { ApiBody, ApiConsumes, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from "@nestjs/swagger";
import type { Request } from "express";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { AuditedInService } from "../../common/decorators/audited.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import { ListPackagesDto, PackagePageView, PackageView, UploadPackageDto } from "./dto/package.dto.js";
import { PackagesService } from "./packages.service.js";

const ZIP_BODY = {
  schema: { type: "string", format: "binary" },
  description: "Chính tệp zip của gói, gửi nguyên như application/zip, tối đa PACKAGE_MAX_BYTES",
} as const;

/** Detect packages a training place hands over, kept for the detect chain (KEHOACH 3.18, 10.9). */
@ApiTags("packages")
@ApiErrors(HttpStatus.UNAUTHORIZED, HttpStatus.FORBIDDEN)
@Roles("ADMIN", "ENGINEER")
@Controller("packages")
export class PackagesController {
  constructor(private readonly packages: PackagesService) {}

  @Get()
  @ApiOperation({ summary: "Các gói detect đã tải lên theo trang, mới trước: tên, cỡ, tên lớp, số ảnh mỗi tập, người tải" })
  @ApiOkResponse({ type: PackagePageView, description: "Một trang gói và tổng số" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  list(@Query() query: ListPackagesDto): Promise<Page<PackageView>> {
    return this.packages.list(query);
  }

  @Post()
  @AuditedInService()
  @ApiConsumes("application/zip")
  @ApiBody(ZIP_BODY)
  @ApiOperation({
    summary: "Tải một gói detect lên: một tệp zip có model.pt và data/ ở gốc, như nơi học giao",
    description:
      "Thân request đi thẳng sang MinIO theo dòng, không giữ cả tệp trong bộ nhớ; quá PACKAGE_MAX_BYTES thì BODY_TOO_LARGE. Rồi api đọc mục " +
      "lục của zip, không giải nén: không phải zip thì PACKAGE_NOT_ZIP; thiếu model.pt, data/data.yaml hay ảnh và nhãn của train và val thì " +
      "PACKAGE_LAYOUT; đường tuyệt đối, .., liên kết, mục mã hoá hay tổng cỡ khi giải quá PACKAGE_MAX_BYTES thì PACKAGE_UNSAFE; names của " +
      "data.yaml không đọc được thì PACKAGE_NAMES; tên đã có thì PACKAGE_TAKEN. Gói bị từ chối không để lại gì. Gói nhận thì có thêm một " +
      "manifest cho worker và một dòng kiểm toán package.upload; gói không sửa, không xoá (KẾ HOẠCH §10.9). MinIO không nhận thì DEPENDENCY_DOWN.",
  })
  @ApiCreatedResponse({ type: PackageView, description: "Gói vừa nhận" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.CONFLICT, HttpStatus.PAYLOAD_TOO_LARGE, HttpStatus.SERVICE_UNAVAILABLE)
  upload(@Query() query: UploadPackageDto, @Req() req: Request, @CurrentViewer() viewer: Viewer): Promise<PackageView> {
    const declared = req.headers["content-length"];
    return this.packages.upload(query.name, req, declared === undefined ? null : Number(declared), viewer);
  }
}
