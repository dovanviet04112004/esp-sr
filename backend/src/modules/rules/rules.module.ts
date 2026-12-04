import { Module } from "@nestjs/common";

import { DevicesModule } from "../devices/devices.module.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { RuleEngine } from "./rule-engine.service.js";
import { RulesController } from "./rules.controller.js";
import { RulesService } from "./rules.service.js";

/** Reminder rules: set by people, judged on board reports and on a sweep, acting by notifications and, for ADMIN, a
 *  capture order (KEHOACH 10.11). */
@Module({
  imports: [DevicesModule, NotificationsModule],
  controllers: [RulesController],
  providers: [RulesService, RuleEngine],
})
export class RulesModule {}
