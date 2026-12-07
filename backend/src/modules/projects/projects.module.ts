import { Module } from "@nestjs/common";

import { AuditModule } from "../audit/audit.module.js";
import { CommandsModule } from "../commands/commands.module.js";
import { DevicesModule } from "../devices/devices.module.js";
import { MqttModule } from "../mqtt/mqtt.module.js";
import { ProjectsController } from "./projects.controller.js";
import { ProjectsService } from "./projects.service.js";

/** Product lines: their counts and the defaults a board gets as it is taken in (KEHOACH 10.6). */
@Module({
  imports: [AuditModule, CommandsModule, DevicesModule, MqttModule],
  controllers: [ProjectsController],
  providers: [ProjectsService],
})
export class ProjectsModule {}
