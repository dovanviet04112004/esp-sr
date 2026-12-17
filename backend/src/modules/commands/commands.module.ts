import { Module } from "@nestjs/common";

import { ActivitiesModule } from "../activities/activities.module.js";
import { AuditModule } from "../audit/audit.module.js";
import { DevicesModule } from "../devices/devices.module.js";
import { MqttModule } from "../mqtt/mqtt.module.js";
import { PhrasesModule } from "../phrases/phrases.module.js";
import { VoicesModule } from "../voices/voices.module.js";
import { CommandsController } from "./commands.controller.js";
import { CommandsService } from "./commands.service.js";

/** Command sets: kept, checked as host/commands.py checks them, and sent with their kinds of work and clips (KEHOACH 10.6). */
@Module({
  imports: [ActivitiesModule, AuditModule, DevicesModule, MqttModule, PhrasesModule, VoicesModule],
  controllers: [CommandsController],
  providers: [CommandsService],
  exports: [CommandsService],
})
export class CommandsModule {}
