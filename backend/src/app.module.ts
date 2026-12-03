import { Module } from "@nestjs/common";

import { configModule } from "./config/configuration.js";
import { DatabaseModule } from "./database/database.module.js";
import { AuditModule } from "./modules/audit/audit.module.js";
import { AuthModule } from "./modules/auth/auth.module.js";
import { HealthModule } from "./modules/health/health.module.js";
import { UsersModule } from "./modules/users/users.module.js";
import { QueueModule } from "./queue/queue.module.js";

@Module({
  imports: [configModule, DatabaseModule, QueueModule, AuditModule, AuthModule, UsersModule, HealthModule],
})
export class AppModule {}
