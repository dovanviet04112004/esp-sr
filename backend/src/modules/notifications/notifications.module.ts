import { Module } from "@nestjs/common";

import { NotificationsController } from "./notifications.controller.js";
import { NotificationsService } from "./notifications.service.js";

/** What people are told: the bell and /notifications read it, the rules write it (KEHOACH 10.11). */
@Module({
  controllers: [NotificationsController],
  providers: [NotificationsService],
  exports: [NotificationsService],
})
export class NotificationsModule {}
