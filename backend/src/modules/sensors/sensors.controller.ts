import { Controller, Get, HttpStatus, Param, Query } from "@nestjs/common";
import { ApiOkResponse, ApiOperation, ApiParam, ApiTags } from "@nestjs/swagger";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { Scoped } from "../../common/decorators/scoped.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import { SensorSeriesDto, SensorSeriesView } from "./dto/sensors.dto.js";
import { SensorsService } from "./sensors.service.js";

@ApiTags("devices")
@ApiErrors(HttpStatus.UNAUTHORIZED)
@Controller("devices")
export class SensorsController {
  constructor(private readonly sensors: SensorsService) {}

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
}
