import { Module } from "@nestjs/common";

import { CapturesModule } from "../captures/captures.module.js";
import { DevicesModule } from "../devices/devices.module.js";
import { VoicesModule } from "../voices/voices.module.js";
import { ActivitiesController, BoardActivitiesController } from "./activities.controller.js";
import { ActivitiesService } from "./activities.service.js";
import { JournalController } from "./journal.controller.js";
import { JournalService } from "./journal.service.js";

/** Journal entries guided by the kind of work: the rules, their way to boards, and the entries that come back (KEHOACH 10.17). */
@Module({
  imports: [CapturesModule, DevicesModule, VoicesModule],
  controllers: [ActivitiesController, BoardActivitiesController, JournalController],
  providers: [ActivitiesService, JournalService],
  exports: [ActivitiesService, JournalService],
})
export class ActivitiesModule {}
