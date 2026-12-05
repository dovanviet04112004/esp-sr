import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { ApiOkResponse, ApiOperation, ApiParam, ApiTags } from "@nestjs/swagger";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { AuditedInService } from "../../common/decorators/audited.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import { BatchView, eachOf, IdsDto } from "../../common/dto/batch.dto.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import {
  ConsentDto,
  CreateSpeakerDto,
  ErasedSpeakerView,
  ListSpeakersDto,
  SpeakerCountsView,
  SpeakerPageView,
  SpeakerRowView,
  SpeakerView,
  UpdateSpeakerDto,
} from "./dto/registry.dto.js";
import { RegistryService } from "./registry.service.js";

const SPEAKER_PARAM = { name: "id", description: "Mã người nói trong sổ", example: "7c2e1f3a-4b5d-4e6f-8a9b-0c1d2e3f4a5b" } as const;
const CONSENT_PARAM = { name: "consentId", description: "Mã phiếu", example: "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d" } as const;

@ApiTags("speakers")
@ApiErrors(HttpStatus.UNAUTHORIZED, HttpStatus.FORBIDDEN)
@Roles("ADMIN", "ENGINEER")
@Controller("speakers")
export class RegistryController {
  constructor(private readonly registry: RegistryService) {}

  @Get()
  @ApiOperation({
    summary: "Người nói trong sổ theo trang, mã mới trước: tìm theo tên và mã, lọc theo phiếu",
    description: "Mỗi người kèm phiếu tốt nhất hôm nay và số mẫu đã thu, đã nhận (KẾ HOẠCH §1.4).",
  })
  @ApiOkResponse({ type: SpeakerPageView, description: "Một trang người nói và tổng số" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  list(@Query() query: ListSpeakersDto): Promise<Page<SpeakerRowView>> {
    return this.registry.list(query);
  }

  @Get("counts")
  @ApiOperation({ summary: "Số người nói theo phiếu tốt nhất hôm nay, cho bộ lọc" })
  @ApiOkResponse({ type: SpeakerCountsView, description: "Số đếm trên mọi người nói" })
  counts(): Promise<SpeakerCountsView> {
    return this.registry.counts();
  }

  @Get(":id")
  @ApiParam(SPEAKER_PARAM)
  @ApiOperation({ summary: "Một người nói: mọi phiếu và số mẫu theo trạng thái" })
  @ApiOkResponse({ type: SpeakerView, description: "Người nói" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  get(@Param("id", ParseUUIDPipe) id: string): Promise<SpeakerView> {
    return this.registry.get(id);
  }

  @Post()
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Thêm một người nói cùng phiếu đồng ý họ đã ký",
    description: "Mã spk_NNN cấp theo thứ tự và không bao giờ dùng lại; tệp chỉ mang mã ấy. Một dòng kiểm toán speaker.create.",
  })
  @ApiOkResponse({ type: SpeakerView, description: "Người nói vừa thêm" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  create(@Body() body: CreateSpeakerDto, @CurrentViewer() viewer: Viewer): Promise<SpeakerView> {
    return this.registry.create(body, viewer);
  }

  @Patch(":id")
  @ApiParam(SPEAKER_PARAM)
  @AuditedInService()
  @ApiOperation({ summary: "Sửa tên, vùng giọng, năm sinh, ghi chú của một người nói", description: "Giọng đã xoá thì SPEAKER_ERASED." })
  @ApiOkResponse({ type: SpeakerView, description: "Người nói sau khi sửa" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT)
  update(@Param("id", ParseUUIDPipe) id: string, @Body() body: UpdateSpeakerDto, @CurrentViewer() viewer: Viewer): Promise<SpeakerView> {
    return this.registry.update(id, body, viewer);
  }

  @Post(":id/consents")
  @ApiParam(SPEAKER_PARAM)
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Ghi thêm một phiếu đồng ý người nói vừa ký", description: "Giọng đã xoá thì SPEAKER_ERASED. Một dòng kiểm toán consent.add." })
  @ApiOkResponse({ type: SpeakerView, description: "Người nói với phiếu mới" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT)
  addConsent(@Param("id", ParseUUIDPipe) id: string, @Body() body: ConsentDto, @CurrentViewer() viewer: Viewer): Promise<SpeakerView> {
    return this.registry.addConsent(id, body, viewer);
  }

  @Post(":id/consents/:consentId/revoke")
  @ApiParam(SPEAKER_PARAM)
  @ApiParam(CONSENT_PARAM)
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Rút một phiếu: người nói không thu thêm được theo phiếu ấy",
    description: "Mẫu đã giữ ở lại tới khi xoá giọng. Phiếu không có hay đã rút thì CONSENT_NOT_FOUND. Một dòng kiểm toán consent.revoke.",
  })
  @ApiOkResponse({ type: SpeakerView, description: "Người nói sau khi rút phiếu" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  revokeConsent(
    @Param("id", ParseUUIDPipe) id: string,
    @Param("consentId", ParseUUIDPipe) consentId: string,
    @CurrentViewer() viewer: Viewer,
  ): Promise<SpeakerView> {
    return this.registry.revokeConsent(id, consentId, viewer);
  }

  @Post(":id/erase")
  @Roles("ADMIN")
  @ApiParam(SPEAKER_PARAM)
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Xoá giọng của một người nói theo yêu cầu: mọi mẫu, mọi tệp dưới mã của họ, rút mọi phiếu, xoá tên",
    description:
      "Chỉ ADMIN; không lấy lại được. Mã spk_NNN giữ lại để không cấp cho ai khác. Mọi dataset chứa giọng ấy bị đánh dấu rút, " +
      "lần dựng đang chờ của nó bị huỷ (KẾ HOẠCH §10.9). Một dòng kiểm toán speaker.erase mang số mẫu, số tệp và số dataset (KẾ HOẠCH §1.4).",
  })
  @ApiOkResponse({ type: ErasedSpeakerView, description: "Số mẫu, số tệp đã xoá và số dataset đã rút" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT, HttpStatus.SERVICE_UNAVAILABLE)
  erase(@Param("id", ParseUUIDPipe) id: string, @CurrentViewer() viewer: Viewer): Promise<ErasedSpeakerView> {
    return this.registry.erase(id, viewer);
  }

  @Post("revoke-many")
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Rút mọi phiếu còn hiệu lực của nhiều người thu",
    description: "Mẫu đã thu vẫn giữ tới khi xoá giọng; người ấy rời việc thu trên mọi board. Một dòng kiểm toán consent.revoke mỗi phiếu. Tối đa 500 mã một lô; mã bị từ chối nằm trong skipped kèm mã lý do (KẾ HOẠCH §10.12).",
  })
  @ApiOkResponse({ type: BatchView, description: "Số đã làm và các mã bỏ qua" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  revokeMany(@Body() body: IdsDto, @CurrentViewer() viewer: Viewer): Promise<BatchView> {
    return eachOf(body.ids, (id) => this.registry.revokeAll(id, viewer));
  }

  @Post("erase-many")
  @Roles("ADMIN")
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Xoá giọng của nhiều người thu",
    description: "Như xoá giọng từng người: mọi mẫu, mọi tệp, mọi phiếu, tên; mã giữ lại. Chỉ ADMIN. Một dòng kiểm toán speaker.erase mỗi người. Tối đa 500 mã một lô; mã bị từ chối nằm trong skipped kèm mã lý do (KẾ HOẠCH §10.12).",
  })
  @ApiOkResponse({ type: BatchView, description: "Số đã làm và các mã bỏ qua" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  eraseMany(@Body() body: IdsDto, @CurrentViewer() viewer: Viewer): Promise<BatchView> {
    return eachOf(body.ids, (id) => this.registry.erase(id, viewer));
  }
}
