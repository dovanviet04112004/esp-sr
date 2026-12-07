import { Module } from "@nestjs/common";

import { AuditModule } from "../audit/audit.module.js";
import { DevicesModule } from "../devices/devices.module.js";
import { MqttModule } from "../mqtt/mqtt.module.js";
import { CommandsController } from "./commands.controller.js";
import { CommandsService } from "./commands.service.js";

/** Command sets: kept, checked as host/commands.py checks them, and sent on down/commands (KEHOACH 10.6). */
@Module({
  imports: [AuditModule, DevicesModule, MqttModule],
  controllers: [CommandsController],
  providers: [CommandsService],
  exports: [CommandsService],
})
export class CommandsModule {}
