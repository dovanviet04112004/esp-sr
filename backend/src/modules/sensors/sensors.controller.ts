import { Controller, Get, HttpStatus, Param, Query } from "@nestjs/common";
import { ApiOkResponse, ApiOperation, ApiParam, ApiTags } from "@nestjs/swagger";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { Scoped } from "../../common/decorators/scoped.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import { JourneyQueryDto, JourneyView } from "./dto/journey.dto.js";
import { SensorSeriesDto, SensorSeriesView } from "./dto/sensors.dto.js";
import { SensorsService } from "./sensors.service.js";
import { TrackService } from "./track.service.js";

@ApiTags("devices")
@ApiErrors(HttpStatus.UNAUTHORIZED)
@Controller("devices")
export class SensorsController {
  constructor(
    private readonly sensors: SensorsService,
    private readonly track: TrackService,
  ) {}

  @Get(":deviceId/sensors")
  @Scoped("device", "deviceId")
  @ApiParam({ name: "deviceId", description: "Mã board", example: "sr-30eda01e4630" })
  @ApiOperation({
    summary: "Chuỗi số đo cảm biến của một board: nhiệt độ, hồng ngoại, ADC, GPS theo khoảng, và đường đi có GPS",
    description:
      "Mỗi up/sensors của board đã nhận một dòng; cửa sổ chia khoảng 288 khoảng (KẾ HOẠCH §10.6). USER chỉ mở được board của mình; board " +
      "khác trả DEVICE_NOT_FOUND như không tồn tại.",
  })
  @ApiOkResponse({ type: SensorSeriesView, description: "Chuỗi theo khoảng và đường đi" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  series(@Param("deviceId") deviceId: string, @Query() query: SensorSeriesDto, @CurrentViewer() viewer: Viewer): Promise<SensorSeriesView> {
    return this.sensors.series(deviceId, query.hours, viewer);
  }

  @Get(":deviceId/journey")
  @Scoped("device", "deviceId")
  @ApiParam({ name: "deviceId", description: "Mã board", example: "sr-30eda01e4630" })
  @ApiOperation({
    summary: "Hành trình của một board: các chặng đứng, đi bộ, chạy, đi xe, di chuyển không bước, từ vết đi trên thẻ",
    description:
      "Mỗi chặng có giờ, thời lượng, quãng đường, số lần chụp và link Google Maps mà người xem bấm mới mở; trang không tải gì của " +
      "dịch vụ bản đồ (KẾ HOẠCH §3.20). Board gửi vết theo file TRK, nên chặng của lúc mất mạng hiện khi board có mạng lại. USER " +
      "chỉ thấy vết của lúc board là của mình; board khác trả DEVICE_NOT_FOUND như không tồn tại.",
  })
  @ApiOkResponse({ type: JourneyView, description: "Các chặng, mới nhất trước" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  journey(@Param("deviceId") deviceId: string, @Query() query: JourneyQueryDto, @CurrentViewer() viewer: Viewer): Promise<JourneyView> {
    return this.track.journey(deviceId, query.hours, viewer);
  }
}
