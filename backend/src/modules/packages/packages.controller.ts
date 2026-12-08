import { Body, Controller, Get, HttpStatus, Param, ParseUUIDPipe, Post, Put, Query, Req } from "@nestjs/common";
import { ApiBody, ApiConsumes, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from "@nestjs/swagger";
import type { Request } from "express";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { AuditedInService } from "../../common/decorators/audited.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import {
  DetectLabelsView,
  ListPackagesDto,
  PackageLabelsDto,
  PackageLabelsView,
  PackagePageView,
  PackageView,
  UploadPackageDto,
} from "./dto/package.dto.js";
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
      "data.yaml không đọc được thì PACKAGE_NAMES; có names_vi mà không đọc được hay khác số lớp thì PACKAGE_NAMES_VI; tên đã có thì " +
      "PACKAGE_TAKEN. Gói bị từ chối không để lại gì. names_vi điền nhãn tiếng Việt cho lớp chưa có nhãn. Gói nhận thì có thêm một " +
      "manifest cho worker và một dòng kiểm toán package.upload; gói không sửa, không xoá (KẾ HOẠCH §10.9). MinIO không nhận thì DEPENDENCY_DOWN.",
  })
  @ApiCreatedResponse({ type: PackageView, description: "Gói vừa nhận" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.CONFLICT, HttpStatus.PAYLOAD_TOO_LARGE, HttpStatus.SERVICE_UNAVAILABLE)
  upload(@Query() query: UploadPackageDto, @Req() req: Request, @CurrentViewer() viewer: Viewer): Promise<PackageView> {
    const declared = req.headers["content-length"];
    return this.packages.upload(query.name, req, declared === undefined ? null : Number(declared), viewer);
  }

  @Get(":id/labels")
  @ApiOperation({ summary: "Các lớp của một gói theo thứ tự data.yaml, mỗi lớp với nhãn tiếng Việt đang có" })
  @ApiOkResponse({ type: PackageLabelsView, description: "Mọi lớp của gói" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  labels(@Param("id", ParseUUIDPipe) id: string): Promise<PackageLabelsView> {
    return this.packages.packageLabels(id);
  }

  @Put(":id/labels")
  @AuditedInService()
  @ApiOperation({
    summary: "Ghi nhãn tiếng Việt cho các lớp của một gói",
    description:
      "Một bảng nhãn chung cho mọi model theo tên lớp (KẾ HOẠCH §10.9), nên sửa ở gói này là sửa cho mọi nơi hiện lớp ấy. Nhãn rỗng thì bỏ " +
      "nhãn, web hiện tên lớp. Tên không thuộc các lớp của gói thì PACKAGE_CLASS_UNKNOWN. Một dòng kiểm toán package.labels.",
  })
  @ApiOkResponse({ type: PackageLabelsView, description: "Mọi lớp của gói với nhãn sau khi ghi" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  setLabels(@Param("id", ParseUUIDPipe) id: string, @Body() body: PackageLabelsDto, @CurrentViewer() viewer: Viewer): Promise<PackageLabelsView> {
    return this.packages.setLabels(id, body.labels, viewer);
  }
}

/** The Vietnamese labels of detect classes, which every page showing a detection reads (KEHOACH 10.9). */
@ApiTags("packages")
@ApiErrors(HttpStatus.UNAUTHORIZED)
@Controller("detect-labels")
export class DetectLabelsController {
  constructor(private readonly packages: PackagesService) {}

  @Get()
  @ApiOperation({
    summary: "Mọi nhãn tiếng Việt của lớp nhận diện, theo tên lớp",
    description: "Web dùng để hiện và tìm lớp bằng tiếng Việt; lớp chưa có nhãn hiện tên lớp của model.",
  })
  @ApiOkResponse({ type: DetectLabelsView, description: "Mọi nhãn, theo tên lớp" })
  all(): Promise<DetectLabelsView> {
    return this.packages.labels();
  }
}
