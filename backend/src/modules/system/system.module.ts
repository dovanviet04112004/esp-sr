import { Module } from "@nestjs/common";

import { DevicesModule } from "../devices/devices.module.js";
import { SystemController } from "./system.controller.js";
import { SystemService } from "./system.service.js";

/** The Sức khoẻ page of the Hệ thống section, read only, ADMIN only (KEHOACH 10.12). */
@Module({
  imports: [DevicesModule],
  controllers: [SystemController],
  providers: [SystemService],
})
export class SystemModule {}
