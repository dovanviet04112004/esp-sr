import { Module } from "@nestjs/common";

import { PartitionsService } from "../../database/partitions.service.js";
import { DevicesModule } from "../devices/devices.module.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { HealthWatch } from "./health-watch.service.js";
import { SystemController } from "./system.controller.js";
import { SystemService } from "./system.service.js";

/** The Sức khoẻ page of the Hệ thống section, read only, ADMIN only (KEHOACH 10.12), the job that keeps the growing
 *  tables it reports on bounded (KEHOACH 10.5), and the watch that tells the ADMIN's bell what the page shows (KEHOACH 10.11). */
@Module({
  imports: [DevicesModule, NotificationsModule],
  controllers: [SystemController],
  providers: [SystemService, PartitionsService, HealthWatch],
})
export class SystemModule {}
