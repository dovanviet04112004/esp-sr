import { Module } from "@nestjs/common";

import { AudienceService } from "./audience.service.js";
import { BoardNotices } from "./board-notices.service.js";
import { NoticeItemsService } from "./notice-items.service.js";
import { NoticeSweep } from "./notice-sweep.service.js";
import { NotificationsController } from "./notifications.controller.js";
import { NotificationsService } from "./notifications.service.js";
import { PushService } from "./push.service.js";

/** The notification centre (KEHOACH 10.11): built-in kinds, news and shared work, the bell's reads and marks, each
 *  person's switches and push devices, and the sweep. A leaf: other modules call it, it calls none of theirs. */
@Module({
  controllers: [NotificationsController],
  providers: [NotificationsService, NoticeItemsService, AudienceService, NoticeSweep, BoardNotices, PushService],
  exports: [NotificationsService, NoticeItemsService],
})
export class NotificationsModule {}
