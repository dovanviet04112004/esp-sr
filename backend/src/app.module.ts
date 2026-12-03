import { Module } from "@nestjs/common";

import { configModule } from "./config/configuration.js";
import { DatabaseModule } from "./database/database.module.js";
import { HealthModule } from "./modules/health/health.module.js";

@Module({
  imports: [configModule, DatabaseModule, HealthModule],
})
export class AppModule {}
