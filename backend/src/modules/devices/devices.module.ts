import { Module } from "@nestjs/common";

import { NotificationsModule } from "../notifications/notifications.module.js";
import { SpeakersModule } from "../speakers/speakers.module.js";

import { BoardOps } from "./board-ops.service.js";
import { BoardTickets } from "./board-tickets.service.js";
import { DevicesController } from "./devices.controller.js";
import { DevicesService } from "./devices.service.js";
import { MqttAuthController } from "./mqtt-auth.controller.js";

@Module({
  imports: [SpeakersModule, NotificationsModule],
  controllers: [DevicesController, MqttAuthController],
  providers: [DevicesService, BoardOps, BoardTickets],
  exports: [DevicesService, BoardOps, BoardTickets],
})
export class DevicesModule {}
