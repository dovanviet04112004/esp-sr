import { Module } from "@nestjs/common";

import { SensorsController } from "./sensors.controller.js";
import { SensorsService } from "./sensors.service.js";

/** Board C's sensor series and its places (KEHOACH 10.6). */
@Module({
  controllers: [SensorsController],
  providers: [SensorsService],
})
export class SensorsModule {}
