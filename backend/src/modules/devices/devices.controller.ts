import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post } from "@nestjs/common";
import { ApiOkResponse, ApiOperation, ApiTags } from "@nestjs/swagger";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { AuditedInService } from "../../common/decorators/audited.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { Scoped } from "../../common/decorators/scoped.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import { DevicesService } from "./devices.service.js";
import {
  AcceptDevicesDto,
  AddDevicesDto,
  AddDevicesView,
  DeviceDetailView,
  DeviceOwnerView,
  DeviceView,
  UpdateDeviceDto,
} from "./dto/device.dto.js";

@ApiTags("devices")
@ApiErrors(HttpStatus.UNAUTHORIZED)
@Controller("devices")
export class DevicesController {
  constructor(private readonly devices: DevicesService) {}

  @Get()
  @ApiOperation({
    summary: "Sổ thiết bị: các board đã nhận, đang online trước",
    description: "Kèm heartbeat và sensors mới nhất của mỗi board. USER chỉ thấy board của mình.",
  })
  @ApiOkResponse({ type: [DeviceView], description: "Các board người gọi được thấy" })
  list(@CurrentViewer() viewer: Viewer): Promise<DeviceView[]> {
    return this.devices.list(viewer);
  }

  @Get("pending")
  @Roles("ADMIN", "ENGINEER")
  @ApiOperation({
    summary: "Board chờ nhận: đã nối broker nhưng chưa có trong sổ",
    description: "Trạng thái và tin mới nhất của chúng vẫn cập nhật, để người nhận biết mình nhận gì (KẾ HOẠCH §10.6).",
  })
  @ApiOkResponse({ type: [DeviceView], description: "Các board chờ nhận, nghe thấy gần nhất trước" })
  @ApiErrors(HttpStatus.FORBIDDEN)
  pending(): Promise<DeviceView[]> {
    return this.devices.pending();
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
