import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Query } from "@nestjs/common";
import { ApiOkResponse, ApiOperation, ApiTags } from "@nestjs/swagger";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { AuditedInService } from "../../common/decorators/audited.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { Scoped } from "../../common/decorators/scoped.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import { DevicesService } from "./devices.service.js";
import {
  AcceptDevicesDto,
  AddDevicesDto,
  AddDevicesView,
  DeviceCountsView,
  DeviceDetailView,
  DeviceOwnerView,
  DevicePageView,
  DeviceView,
  ListDevicesDto,
  UpdateDeviceDto,
  UpdateDevicesDto,
  UpdatedDevicesView,
} from "./dto/device.dto.js";

@ApiTags("devices")
@ApiErrors(HttpStatus.UNAUTHORIZED)
@Controller("devices")
export class DevicesController {
  constructor(private readonly devices: DevicesService) {}

  @Get()
  @ApiOperation({
    summary: "Sổ thiết bị theo trang: tìm, lọc theo trạng thái và chip, board chờ nhận trước",
    description:
      "Kèm heartbeat và sensors mới nhất của mỗi board. Lọc offline thì board offline lâu nhất trước. USER chỉ thấy board trong sổ của mình; lọc pending với USER ra rỗng.",
  })
  @ApiOkResponse({ type: DevicePageView, description: "Một trang board và tổng số khớp bộ lọc" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  list(@Query() query: ListDevicesDto, @CurrentViewer() viewer: Viewer): Promise<Page<DeviceView>> {
    return this.devices.list(viewer, query);
  }

  @Get("counts")
  @ApiOperation({ summary: "Số board theo trạng thái và theo chip, cho các lựa chọn của bộ lọc và số chờ nhận trên thanh bên" })
  @ApiOkResponse({ type: DeviceCountsView, description: "Số đếm trong phạm vi người gọi được thấy" })
  counts(@CurrentViewer() viewer: Viewer): Promise<DeviceCountsView> {
    return this.devices.counts(viewer);
  }

  @Get("owners")
  @Roles("ADMIN", "ENGINEER")
  @ApiOperation({ summary: "Các tài khoản USER đang mở, để chọn chủ cho board" })
  @ApiOkResponse({ type: [DeviceOwnerView], description: "Tên và email của từng tài khoản" })
  @ApiErrors(HttpStatus.FORBIDDEN)
  owners(): Promise<DeviceOwnerView[]> {
    return this.devices.owners();
  }

  @Post()
  @Roles("ADMIN", "ENGINEER")
  @AuditedInService()
  @ApiOperation({
    summary: "Đưa một hay nhiều board vào sổ, kể cả board chưa từng nối",
    description: "Một danh sách CSV đi qua đây theo lô; dòng nào không vào được thì báo lý do riêng, các dòng khác vẫn vào.",
  })
  @ApiOkResponse({ type: AddDevicesView, description: "Board đã vào và các dòng bị từ chối" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.FORBIDDEN)
  @HttpCode(HttpStatus.OK)
  add(@Body() body: AddDevicesDto, @CurrentViewer() viewer: Viewer): Promise<AddDevicesView> {
    return this.devices.add(body, viewer);
  }

  @Post("accept")
  @Roles("ADMIN", "ENGINEER")
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Nhận cả loạt board chờ nhận vào sổ, cùng một chủ nếu có" })
  @ApiOkResponse({ type: [DeviceView], description: "Các board sau khi nhận" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.FORBIDDEN)
  accept(@Body() body: AcceptDevicesDto, @CurrentViewer() viewer: Viewer): Promise<DeviceView[]> {
    return this.devices.accept(body, viewer);
  }

  @Post("update-many")
  @Roles("ADMIN", "ENGINEER")
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Đổi chủ, chip hay loại board của nhiều board cùng lúc",
    description: "Trường không gửi thì giữ nguyên; không gửi trường nào thì trả NOTHING_TO_CHANGE. Mỗi board một dòng kiểm toán.",
  })
  @ApiOkResponse({ type: UpdatedDevicesView, description: "Mã các board đã đổi" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.FORBIDDEN)
  updateMany(@Body() body: UpdateDevicesDto, @CurrentViewer() viewer: Viewer): Promise<UpdatedDevicesView> {
    return this.devices.updateMany(body, viewer);
  }

  @Get(":deviceId")
  @Scoped("device", "deviceId")
  @ApiOperation({
    summary: "Một board: trạng thái, heartbeat, sensors, telemetry mới nhất và các sự kiện gần nhất",
    description: "USER chỉ mở được board của mình; board khác trả DEVICE_NOT_FOUND như không tồn tại.",
  })
  @ApiOkResponse({ type: DeviceDetailView, description: "Board và tin mới nhất của nó" })
  @ApiErrors(HttpStatus.NOT_FOUND)
  detail(@Param("deviceId") deviceId: string): Promise<DeviceDetailView> {
    return this.devices.detail(deviceId);
  }

  @Patch(":deviceId")
  @Roles("ADMIN", "ENGINEER")
  @AuditedInService()
  @ApiOperation({ summary: "Đổi tên hay chủ của một board" })
  @ApiOkResponse({ type: DeviceView, description: "Board sau khi đổi" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.FORBIDDEN, HttpStatus.NOT_FOUND)
  update(
    @Param("deviceId") deviceId: string,
    @Body() body: UpdateDeviceDto,
    @CurrentViewer() viewer: Viewer,
  ): Promise<DeviceView> {
    return this.devices.update(deviceId, body, viewer);
  }
}
