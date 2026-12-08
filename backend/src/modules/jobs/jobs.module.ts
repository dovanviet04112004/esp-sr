import { Module } from "@nestjs/common";

import { MinioService } from "../../common/storage/minio.service.js";
import { ChainsController } from "./chains.controller.js";
import { ChainsService } from "./chains.service.js";
import { JobsController } from "./jobs.controller.js";
import { JobsService } from "./jobs.service.js";

/** The job and chain tables for the workers: create, cancel, logs, progress, values and retries (KEHOACH 10.9). */
@Module({
  controllers: [JobsController, ChainsController],
  providers: [JobsService, ChainsService, MinioService],
  exports: [JobsService, ChainsService],
})
export class JobsModule {}
