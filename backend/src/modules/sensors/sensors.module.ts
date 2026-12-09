import { Module } from "@nestjs/common";

import { SensorsController } from "./sensors.controller.js";
import { SensorsService } from "./sensors.service.js";
import { TrackService } from "./track.service.js";

/** Board C's sensor series, its places, and the walked track with its journey (KEHOACH 3.20, 10.6). */
@Module({
  controllers: [SensorsController],
  providers: [SensorsService, TrackService],
  exports: [TrackService],
})
export class SensorsModule {}
