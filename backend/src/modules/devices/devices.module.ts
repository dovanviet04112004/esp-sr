import { Module } from "@nestjs/common";

import { BoardOps } from "./board-ops.service.js";
import { DevicesController } from "./devices.controller.js";
import { DevicesService } from "./devices.service.js";

@Module({
  controllers: [DevicesController],
  providers: [DevicesService, BoardOps],
  exports: [DevicesService, BoardOps],
})
export class DevicesModule {}
