import { Module } from "@nestjs/common";

import { AuditModule } from "../audit/audit.module.js";
import { AuthModule } from "../auth/auth.module.js";
import { DevicesModule } from "../devices/devices.module.js";
import { MqttModule } from "../mqtt/mqtt.module.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { UsersModule } from "../users/users.module.js";
import { ClaimsController } from "./claims.controller.js";
import { ClaimsService } from "./claims.service.js";

/** Claim links: how a board reaches an end user's account without staff typing it (KEHOACH 10.6). */
@Module({
  imports: [AuditModule, AuthModule, DevicesModule, MqttModule, NotificationsModule, UsersModule],
  controllers: [ClaimsController],
  providers: [ClaimsService],
})
export class ClaimsModule {}
