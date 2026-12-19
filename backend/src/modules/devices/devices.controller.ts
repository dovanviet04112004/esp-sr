import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Query } from "@nestjs/common";
import { ApiAcceptedResponse, ApiOkResponse, ApiOperation, ApiTags } from "@nestjs/swagger";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { AuditedInService } from "../../common/decorators/audited.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { Scoped } from "../../common/decorators/scoped.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import { NavLogDto } from "../board-files/dto/board-file.dto.js";
import { BoardOps } from "./board-ops.service.js";
import { DevicesService } from "./devices.service.js";
import {
  AcceptDevicesDto,
  CaptureDto,
  CaptureSentView,
  DeviceCountsView,
  DeviceDetailView,
  DeviceOwnerView,
  DevicePageView,
  DeviceView,
  ListDevicesDto,
  SentView,
  SetConfigDto,
  SetVolumeDto,
  TicketResetView,
  WifiForgetDto,
  WifiJoinDto,
  UpdateDeviceDto,
  UpdateDevicesDto,
  UpdatedDevicesView, WebPinView } from "./dto/device.dto.js";

@ApiTags("devices")
@ApiErrors(HttpStatus.UNAUTHORIZED)
@Controller("devices")
export class DevicesController {
  constructor(
    private readonly devices: DevicesService,
    private readonly ops: BoardOps,
  ) {}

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
  detail(@Param("deviceId") deviceId: string, @CurrentViewer() viewer: Viewer): Promise<DeviceDetailView> {
    return this.devices.detail(deviceId, viewer);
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

  @Post(":deviceId/capture")
  @Scoped("device", "deviceId")
  @AuditedInService()
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: "Bảo board chụp một ảnh, hay ghi một mục nhật ký có lời ghi chú, rồi chờ board trả lời; ảnh nào board cũng nhận diện",
    description:
      "USER chỉ ra lệnh được cho board của mình. Board offline trả DEVICE_OFFLINE: down/cmd không giữ lại để gửi sau. Board không có " +
      "tính năng camera trả FEATURE_MISSING. Mỗi board một lệnh chụp: lệnh trước chưa xong (ảnh chưa chụp, hay lời ghi chú chưa ghi " +
      "xong) thì VISION_BUSY ngay, không gửi gì. api chờ board tới CAPTURE_ANSWER_SECONDS: đã chụp thì TAKEN, board bận việc khác thì " +
      "409 VISION_BUSY, camera hỏng thì 409 CAMERA_FAIL, không trả lời thì WAITING. Lần chụp về trang Ảnh khi đủ phần (KẾ HOẠCH §10.6).",
  })
  @ApiAcceptedResponse({ type: CaptureSentView, description: "Board đã chụp, hay chưa trả lời kịp" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT, HttpStatus.SERVICE_UNAVAILABLE)
  capture(@Param("deviceId") deviceId: string, @Body() body: CaptureDto, @CurrentViewer() viewer: Viewer): Promise<CaptureSentView> {
    return this.ops.capture(deviceId, body.mode, viewer);
  }

  @Post(":deviceId/nav-log")
  @Roles("ADMIN", "ENGINEER")
  @AuditedInService()
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: "Bảo board ghi nhật ký thô định vị (IMU 100 lần mỗi giây và mọi câu GPS) ra thẻ trong một số phút, hay dừng",
    description:
      "Chỉ quản trị và kỹ sư. minutes 0 dừng lần đang ghi. Board ghi mỗi 10 phút một file NAV, gửi về qua up/file khi có mạng; file hiện ở " +
      "danh sách file của board. Board offline trả DEVICE_OFFLINE; board không có tính năng sensors trả FEATURE_MISSING. Một dòng kiểm " +
      "toán device.nav_log (KẾ HOẠCH §3.20).",
  })
  @ApiAcceptedResponse({ type: SentView, description: "Lệnh đã gửi tới board" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.FORBIDDEN, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT, HttpStatus.SERVICE_UNAVAILABLE)
  navLog(@Param("deviceId") deviceId: string, @Body() body: NavLogDto, @CurrentViewer() viewer: Viewer): Promise<SentView> {
    return this.ops.navLog(deviceId, body.minutes, viewer);
  }

  @Post(":deviceId/web-pin")
  @Scoped("device", "deviceId")
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Đổi mã PIN của trang board: mã 6 số mới, giữ khi board xác nhận đã ghi; phiên mở bằng mã cũ kết thúc",
    description:
      "Quản trị, kỹ sư và chủ board. Chỉ khi board online bằng firmware chính, không thì DEVICE_OFFLINE (board ở app cứu hộ cũng " +
      "vậy). api gửi SET_CONFIG web/pin rồi chờ sự kiện CONFIG WEB_PIN của board trong CONFIG_ANSWER_SECONDS: có thì giữ mã mới; " +
      "board từ chối thì CONFIG_REFUSED hay CONFIG_NOT_SAVED, không trả lời thì BOARD_NO_ANSWER, và cả hai giữ mã cũ, gửi lại nó " +
      "cho board. Đang chờ một lần đổi khác thì BOARD_BUSY. Board không có tính năng board_page thì BOARD_NO_PAGE; board chưa có " +
      "chủ thì BOARD_NO_OWNER, vì mã chỉ có khi board có chủ (KẾ HOẠCH §10.7). Broker không nối thì 503 BROKER_DOWN. Mỗi lần đổi một " +
      "dòng kiểm toán device.web_pin.",
  })
  @ApiOkResponse({ type: WebPinView, description: "Mã mới board đã xác nhận" })
  @ApiErrors(HttpStatus.NOT_FOUND, HttpStatus.CONFLICT, HttpStatus.SERVICE_UNAVAILABLE)
  renewPin(@Param("deviceId") deviceId: string, @CurrentViewer() viewer: Viewer): Promise<WebPinView> {
    return this.ops.renewPin(deviceId, viewer);
  }

  @Post(":deviceId/ticket/reset")
  @Roles("ADMIN", "ENGINEER")
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Gỡ vé broker của một board: board về Chờ nhận, phiên đang mở bị đóng",
    description:
      "Xoá sha256 của vé và lúc board dùng vé, đưa board về PENDING, xoá các lần đăng nhập EMQX đã nhớ rồi đóng phiên của board. Board " +
      "bị từ chối ba lần thì nối lại bằng mã lô và chờ được nhận lại; nhận lại thì nó có vé mới. Dùng khi board lạc vé, tắt quá hạn vé, " +
      "hay nghi lộ vé (KẾ HOẠCH §10.6). Một dòng kiểm toán device.ticket_reset.",
  })
  @ApiOkResponse({ type: TicketResetView, description: "Đã gỡ vé; closed nói phiên của board đã đóng chưa" })
  @ApiErrors(HttpStatus.FORBIDDEN, HttpStatus.NOT_FOUND)
  resetTicket(@Param("deviceId") deviceId: string, @CurrentViewer() viewer: Viewer): Promise<TicketResetView> {
    return this.devices.resetTicket(deviceId, viewer);
  }

  @Post(":deviceId/time")
  @Roles("ADMIN", "ENGINEER")
  @AuditedInService()
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: "Gửi giờ của máy chủ xuống board ngay",
    description: "api tự gửi SET_TIME khi board online và mỗi clock.window_s của contracts/vision.yaml; lệnh này gửi thêm một lần (KẾ HOẠCH §3.19).",
  })
  @ApiAcceptedResponse({ type: SentView, description: "Đã gửi lên broker" })
  @ApiErrors(HttpStatus.FORBIDDEN, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT, HttpStatus.SERVICE_UNAVAILABLE)
  setTime(@Param("deviceId") deviceId: string, @CurrentViewer() viewer: Viewer): Promise<SentView> {
    return this.ops.setTime(deviceId, viewer);
  }

  @Post(":deviceId/volume")
  @Scoped("device", "deviceId")
  @AuditedInService()
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: "Đổi âm lượng của board từ xa",
    description:
      "Chủ board và quản trị. Gửi SET_CONFIG speak/volume; board áp dụng, kêu một tiếng ở mức mới và báo mức đang chạy ở volumePercent " +
      "của heartbeat (KẾ HOẠCH §10.6). Board offline thì DEVICE_OFFLINE; board không có tính năng speaker thì FEATURE_MISSING.",
  })
  @ApiAcceptedResponse({ type: SentView, description: "Đã gửi lên broker" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT, HttpStatus.SERVICE_UNAVAILABLE)
  setVolume(@Param("deviceId") deviceId: string, @Body() body: SetVolumeDto, @CurrentViewer() viewer: Viewer): Promise<SentView> {
    return this.ops.setVolume(deviceId, body.value, viewer);
  }

  @Post(":deviceId/wifi/scan")
  @Scoped("device", "deviceId")
  @AuditedInService()
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: "Bảo board quét Wi-Fi từ xa",
    description: "Chủ board và quản trị, chỉ board có tính năng board_page, không thì BOARD_NO_PAGE. Kết quả về up/wifi, đẩy qua socket (KẾ HOẠCH §10.6).",
  })
  @ApiAcceptedResponse({ type: SentView, description: "Đã gửi lên broker" })
  @ApiErrors(HttpStatus.NOT_FOUND, HttpStatus.CONFLICT, HttpStatus.SERVICE_UNAVAILABLE)
  wifiScan(@Param("deviceId") deviceId: string, @CurrentViewer() viewer: Viewer): Promise<SentView> {
    return this.ops.wifi(deviceId, "SCAN", viewer);
  }

  @Post(":deviceId/wifi/join")
  @Scoped("device", "deviceId")
  @AuditedInService()
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: "Bảo board nối một mạng Wi-Fi khác, từ xa",
    description:
      "Chủ board và quản trị, chỉ board có trang. Board thử mạng mới và chỉ giữ khi nối lại được broker trong NET_WIFI_REMOTE_KEEP_S, " +
      "không thì quay về mạng cũ; kết quả (OK, WRONG_PASSWORD, NO_NETWORK, TIMEOUT, NO_SERVER, BUSY) về last của up/wifi (KẾ HOẠCH §7.2, " +
      "§10.6). Mật khẩu chỉ đi xuống board: không lưu, không log, dòng kiểm toán chỉ ghi tên mạng.",
  })
  @ApiAcceptedResponse({ type: SentView, description: "Đã gửi lên broker" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT, HttpStatus.SERVICE_UNAVAILABLE)
  wifiJoin(@Param("deviceId") deviceId: string, @Body() body: WifiJoinDto, @CurrentViewer() viewer: Viewer): Promise<SentView> {
    return this.ops.wifi(deviceId, "JOIN", viewer, body.ssid, body.password);
  }

  @Post(":deviceId/wifi/forget")
  @Scoped("device", "deviceId")
  @AuditedInService()
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: "Bảo board quên một mạng đã nhớ, từ xa",
    description: "Chủ board và quản trị, chỉ board có trang. Mạng đang nối không quên được từ xa: board trả REFUSED ở last của up/wifi (KẾ HOẠCH §7.2).",
  })
  @ApiAcceptedResponse({ type: SentView, description: "Đã gửi lên broker" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT, HttpStatus.SERVICE_UNAVAILABLE)
  wifiForget(@Param("deviceId") deviceId: string, @Body() body: WifiForgetDto, @CurrentViewer() viewer: Viewer): Promise<SentView> {
    return this.ops.wifi(deviceId, "FORGET", viewer, body.ssid);
  }

  @Post(":deviceId/config")
  @Roles("ADMIN", "ENGINEER")
  @AuditedInService()
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: "Đổi một cài đặt của board bằng SET_CONFIG",
    description:
      "Khoá sai khuôn của device_cmd trả VALIDATION_FAILED. Board áp dụng rồi ghi NVS, không trả lời; khoá hay giá trị nó không nhận " +
      "thì nó báo ERROR CONFIG_REFUSED, NVS không ghi được thì CONFIG_NOT_SAVED, ở sự kiện.",
  })
  @ApiAcceptedResponse({ type: SentView, description: "Đã gửi lên broker" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.FORBIDDEN, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT, HttpStatus.SERVICE_UNAVAILABLE)
  setConfig(@Param("deviceId") deviceId: string, @Body() body: SetConfigDto, @CurrentViewer() viewer: Viewer): Promise<SentView> {
    return this.ops.setConfig(deviceId, body.key, body.value, viewer);
  }
}
