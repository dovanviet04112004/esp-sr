import { Module } from "@nestjs/common";

import { PartitionsService } from "../../database/partitions.service.js";
import { DevicesModule } from "../devices/devices.module.js";
import { SystemController } from "./system.controller.js";
import { SystemService } from "./system.service.js";

/** The Sức khoẻ page of the Hệ thống section, read only, ADMIN only (KEHOACH 10.12), and the job that keeps the growing
 *  tables it reports on bounded (KEHOACH 10.5). */
@Module({
  imports: [DevicesModule],
  controllers: [SystemController],
  providers: [SystemService, PartitionsService],
})
export class SystemModule {}
