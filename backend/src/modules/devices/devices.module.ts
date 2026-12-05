import { Module } from "@nestjs/common";

import { SpeakersModule } from "../speakers/speakers.module.js";

import { BoardOps } from "./board-ops.service.js";
import { DevicesController } from "./devices.controller.js";
import { DevicesService } from "./devices.service.js";
import { GroupsController } from "./groups.controller.js";
import { GroupsService } from "./groups.service.js";

@Module({
  imports: [SpeakersModule],
  controllers: [DevicesController, GroupsController],
  providers: [DevicesService, BoardOps, GroupsService],
  exports: [DevicesService, BoardOps],
})
export class DevicesModule {}
