import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put, Query, StreamableFile } from "@nestjs/common";
import { ApiOkResponse, ApiOperation, ApiParam, ApiTags } from "@nestjs/swagger";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { AuditedInService } from "../../common/decorators/audited.decorator.js";
import { Heavy } from "../../common/decorators/heavy.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import { DatasetsService } from "./datasets.service.js";
import {
  DatasetBuildView,
  DatasetCountsView,
  DatasetItemPageView,
  type DatasetItemView,
  DatasetPageView,
  DatasetPreviewView,
  type DatasetRowView,
  DatasetRuleDto,
  DatasetView,
  ListDatasetItemsDto,
  ListDatasetsDto,
  SetDatasetUsesDto,
} from "./dto/dataset.dto.js";

const DATASET_PARAM = { name: "id", description: "Mã dataset", example: "6c2a4e8f-1b3d-4f5a-9c7e-0d2b4f6a8c1e" } as const;

@ApiTags("datasets")
@ApiErrors(HttpStatus.UNAUTHORIZED, HttpStatus.FORBIDDEN)
@Roles("ADMIN", "ENGINEER")
@Controller("datasets")
export class DatasetsController {
  constructor(private readonly datasets: DatasetsService) {}

  @Get()
  @ApiOperation({ summary: "Các dataset đã đóng băng theo trang, mới trước: tìm theo tên và ghi chú, lọc dựng được hay đã rút" })
  @ApiOkResponse({ type: DatasetPageView, description: "Một trang dataset và tổng số" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  list(@Query() query: ListDatasetsDto): Promise<Page<DatasetRowView>> {
    return this.datasets.list(query);
  }

  @Get("counts")
  @ApiOperation({ summary: "Số dataset dựng được và đã rút, cho bộ lọc" })
  @ApiOkResponse({ type: DatasetCountsView, description: "Số đếm trên mọi dataset" })
  counts(): Promise<DatasetCountsView> {
    return this.datasets.counts();
  }

  @Heavy()
  @Post("preview")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Xem trước một dataset: bản thu, người nói và giây của từng vai, số bị bỏ kèm lý do; không ghi gì",
    description:
      "Mẫu ACCEPTED khớp bộ lọc; mỗi người nói nhận vai theo phiếu đồng ý còn hiệu lực và thứ tự sha256(<tên>:<mã>), giữ vai của phiên bản " +
      "trước cùng tên (KẾ HOẠCH §10.9). Hai tỉ lệ cộng quá 1 thì SHARES_TOO_LARGE, từ ngày sau tới ngày thì DAYS_REVERSED.",
  })
  @ApiOkResponse({ type: DatasetPreviewView, description: "Dataset nếu đóng băng bây giờ" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  preview(@Body() body: DatasetRuleDto): Promise<DatasetPreviewView> {
    return this.datasets.preview(body);
  }

  @Post()
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Đóng băng một dataset: phiên bản kế của tên ấy, manifest vào bucket datasets, không bao giờ sửa",
    description:
      "Cùng luật như xem trước. Không bản thu nào thì DATASET_EMPTY; hai người cùng đóng băng một tên cùng lúc thì một người nhận " +
      "DATASET_VERSION_TAKEN. Một dòng kiểm toán dataset.freeze.",
  })
  @ApiOkResponse({ type: DatasetView, description: "Dataset vừa đóng băng" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.CONFLICT, HttpStatus.SERVICE_UNAVAILABLE)
  freeze(@Body() body: DatasetRuleDto, @CurrentViewer() viewer: Viewer): Promise<DatasetView> {
    return this.datasets.freeze(body, viewer);
  }

  @Get(":id")
  @ApiParam(DATASET_PARAM)
  @ApiOperation({ summary: "Một dataset: bộ lọc, các vai, người nói, manifest, các lần dựng và máy đang giữ bản chép" })
  @ApiOkResponse({ type: DatasetView, description: "Một dataset với bộ lọc, các vai và các lần dựng" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  get(@Param("id", ParseUUIDPipe) id: string): Promise<DatasetView> {
    return this.datasets.get(id);
  }

  @Get(":id/items")
  @ApiParam(DATASET_PARAM)
  @ApiOperation({ summary: "Các bản thu của một dataset theo trang, lọc theo vai và người nói" })
  @ApiOkResponse({ type: DatasetItemPageView, description: "Một trang bản thu và tổng số" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  items(@Param("id", ParseUUIDPipe) id: string, @Query() query: ListDatasetItemsDto): Promise<Page<DatasetItemView>> {
    return this.datasets.items(id, query);
  }

  @Get(":id/manifest")
  @ApiParam(DATASET_PARAM)
  @ApiOperation({ summary: "Manifest của một dataset đúng như đã đóng băng, tải về dạng JSON" })
  @ApiOkResponse({ description: "Tệp manifest JSON đúng như lúc đóng băng", content: { "application/json": { schema: { type: "object" } } } })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.SERVICE_UNAVAILABLE)
  async manifest(@Param("id", ParseUUIDPipe) id: string): Promise<StreamableFile> {
    const file = await this.datasets.manifest(id);
    return new StreamableFile(file.body, { type: "application/json", length: file.body.length, disposition: `attachment; filename="${file.folder}.json"` });
  }

  @Put(":id/uses")
  @ApiParam(DATASET_PARAM)
  @AuditedInService()
  @ApiOperation({
    summary: "Đặt dấu Dùng để học của một dataset: Lệnh và từng câu đánh thức",
    description:
      "Gửi đủ các dấu muốn bật; dấu không nêu thì tắt. Bấm Huấn luyện lại một mô hình thì chuỗi lấy mọi dataset đang bật cho nó, wake theo " +
      "đúng từ đánh thức trong config (KẾ HOẠCH §10.9). Câu đánh thức không có bản thu nào trong dataset thì VALIDATION_FAILED; dataset đã " +
      "rút chỉ tắt được, bật thì DATASET_WITHDRAWN. Mỗi dấu đổi một dòng kiểm toán dataset.use.",
  })
  @ApiOkResponse({ type: DatasetView, description: "Dataset với các dấu sau khi đặt" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT)
  setUses(@Param("id", ParseUUIDPipe) id: string, @Body() body: SetDatasetUsesDto, @CurrentViewer() viewer: Viewer): Promise<DatasetView> {
    return this.datasets.setUses(id, body, viewer);
  }

  @Post(":id/build")
  @ApiParam(DATASET_PARAM)
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Dựng một dataset trên worker: chép tệp xuống raw/app/ theo sha256 rồi cắt split (make app-split)",
    description:
      "Dataset đã rút thì DATASET_WITHDRAWN; phiếu của một người nói không còn cho vai của họ thì CONSENT_MISSING; không máy nào còn sống " +
      "chạy được lệnh thì GOAL_UNAVAILABLE. Một dòng kiểm toán dataset.build (KẾ HOẠCH §10.9).",
  })
  @ApiOkResponse({ type: DatasetBuildView, description: "Job dựng vừa xếp" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT)
  build(@Param("id", ParseUUIDPipe) id: string, @CurrentViewer() viewer: Viewer): Promise<DatasetBuildView> {
    return this.datasets.build(id, viewer);
  }
}
