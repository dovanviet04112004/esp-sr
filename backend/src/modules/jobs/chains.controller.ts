import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query } from "@nestjs/common";
import { ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiParam, ApiTags } from "@nestjs/swagger";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { AuditedInService } from "../../common/decorators/audited.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import { BatchView, eachOf, IdsDto } from "../../common/dto/batch.dto.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import { ChainsService } from "./chains.service.js";
import {
  ChainCountsView,
  ChainDetailView,
  ChainOfferView,
  ChainPageView,
  ChainView,
  CreateChainDto,
  GiveValuesDto,
  ListChainsDto,
} from "./dto/chain.dto.js";

const CHAIN_PARAM = { name: "id", description: "Mã chuỗi", example: "7a1b2c3d-4e5f-4a6b-8c9d-0e1f2a3b4c5d" } as const;

@ApiTags("chains")
@ApiErrors(HttpStatus.UNAUTHORIZED, HttpStatus.FORBIDDEN)
@Roles("ADMIN", "ENGINEER")
@Controller("chains")
export class ChainsController {
  constructor(private readonly chains: ChainsService) {}

  @Get()
  @ApiOperation({ summary: "Chuỗi học theo trang, mới nhất trước: tìm theo tên chuỗi hay run, lọc theo trạng thái" })
  @ApiOkResponse({ type: ChainPageView, description: "Một trang chuỗi và tổng số" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  list(@Query() query: ListChainsDto): Promise<Page<ChainView>> {
    return this.chains.list(query);
  }

  @Get("counts")
  @ApiOperation({ summary: "Số lượt theo trạng thái và theo chuỗi, cho các lựa chọn của bộ lọc" })
  @ApiOkResponse({ type: ChainCountsView, description: "Số đếm trên mọi lượt" })
  counts(): Promise<ChainCountsView> {
    return this.chains.counts();
  }

  @Get("catalogue")
  @ApiOperation({
    summary: "Các chuỗi chạy được bây giờ: danh mục của những máy còn sống",
    description: "Mỗi chuỗi kèm các bước theo thứ tự, bước ra và nhận run, giá trị bước phải chờ, và các máy chạy được cả chuỗi.",
  })
  @ApiOkResponse({ type: [ChainOfferView], description: "Chuỗi theo tên" })
  catalogue(): Promise<ChainOfferView[]> {
    return this.chains.catalogue();
  }

  @Get(":id")
  @ApiParam(CHAIN_PARAM)
  @ApiOperation({ summary: "Một chuỗi cùng các bước của nó" })
  @ApiOkResponse({ type: ChainDetailView, description: "Chuỗi, máy, run và từng bước" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  get(@Param("id", ParseUUIDPipe) id: string): Promise<ChainDetailView> {
    return this.chains.get(id);
  }

  @Post()
  @AuditedInService()
  @ApiOperation({
    summary: "Chạy một chuỗi học",
    description:
      "Chuỗi phải nằm trong danh mục của một máy còn sống, không thì CHAIN_UNAVAILABLE; chip lạ trả CHIP_UNKNOWN. Các bước chạy lần lượt trên máy nhận bước đầu; bước cần giá trị chưa có (như ROW=) chờ ở WAITING. Chip khác chip mặc định bỏ các bước deploy.",
  })
  @ApiCreatedResponse({ type: ChainDetailView, description: "Chuỗi vừa xếp và các bước của nó" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.CONFLICT)
  create(@Body() body: CreateChainDto, @CurrentViewer() viewer: Viewer): Promise<ChainDetailView> {
    return this.chains.create(body, viewer);
  }

  @Post(":id/cancel")
  @ApiParam(CHAIN_PARAM)
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Huỷ một chuỗi",
    description: "Bước đang chạy thành CANCELLING như khi huỷ một job; các bước chưa chạy thành CANCELLED. Chuỗi đã dừng trả CHAIN_NOT_RUNNING.",
  })
  @ApiOkResponse({ type: ChainDetailView, description: "Chuỗi sau khi huỷ" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT)
  cancel(@Param("id", ParseUUIDPipe) id: string, @CurrentViewer() viewer: Viewer): Promise<ChainDetailView> {
    return this.chains.cancel(id, viewer);
  }

  @Post(":id/values")
  @ApiParam(CHAIN_PARAM)
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Nhập giá trị các bước đang chờ",
    description: "Giá trị vào mọi bước chưa chạy; bước hết chờ thành QUEUED. Tên không bước nào chờ trả VALUE_NOT_NEEDED.",
  })
  @ApiOkResponse({ type: ChainDetailView, description: "Chuỗi sau khi nhận giá trị" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT)
  give(@Param("id", ParseUUIDPipe) id: string, @Body() body: GiveValuesDto, @CurrentViewer() viewer: Viewer): Promise<ChainDetailView> {
    return this.chains.give(id, body, viewer);
  }

  @Post(":id/retry")
  @ApiParam(CHAIN_PARAM)
  @AuditedInService()
  @ApiOperation({
    summary: "Chạy lại từ bước hỏng",
    description:
      "Chuỗi mới gồm bước đầu chưa xong và các bước sau, ghim cùng máy, mang theo run đã có. Bước học bị dừng giữa chừng thì học tiếp từ trạng thái nó đã lưu, " +
      "bước tự hỏng thì chạy từ đầu (KẾ HOẠCH §10.9). Chuỗi chưa dừng hay đã xong trả CHAIN_NOT_STOPPED.",
  })
  @ApiCreatedResponse({ type: ChainDetailView, description: "Chuỗi mới" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT)
  retry(@Param("id", ParseUUIDPipe) id: string, @CurrentViewer() viewer: Viewer): Promise<ChainDetailView> {
    return this.chains.retry(id, viewer);
  }

  @Post("cancel-many")
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Huỷ nhiều lượt huấn luyện",
    description: "Như huỷ từng lượt: các bước còn chờ huỷ, bước đang chạy dừng; lượt đã xong bỏ qua. Tối đa 500 mã một lô; mã bị từ chối nằm trong skipped kèm mã lý do (KẾ HOẠCH §10.12).",
  })
  @ApiOkResponse({ type: BatchView, description: "Số đã làm và các mã bỏ qua" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  cancelMany(@Body() body: IdsDto, @CurrentViewer() viewer: Viewer): Promise<BatchView> {
    return eachOf(body.ids, (id) => this.chains.cancel(id, viewer));
  }
}
