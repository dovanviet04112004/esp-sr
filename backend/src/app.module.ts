import { Module } from "@nestjs/common";

import { configModule } from "./config/configuration.js";
import { DatabaseModule } from "./database/database.module.js";
import { HealthModule } from "./modules/health/health.module.js";
import { QueueModule } from "./queue/queue.module.js";

@Module({
  imports: [configModule, DatabaseModule, QueueModule, HealthModule],
})
export class AppModule {}
