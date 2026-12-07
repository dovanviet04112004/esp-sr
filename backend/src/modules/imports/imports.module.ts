import { Module } from "@nestjs/common";

import { MinioService } from "../../common/storage/minio.service.js";
import { CapturesModule } from "../captures/captures.module.js";
import { JobsModule } from "../jobs/jobs.module.js";
import { ImportsController } from "./imports.controller.js";
import { ImportsService } from "./imports.service.js";

/** Corpora imported on the web and the jobs that screen them (KEHOACH 10.9). */
@Module({
  imports: [JobsModule, CapturesModule],
  controllers: [ImportsController],
  providers: [ImportsService, MinioService],
})
export class ImportsModule {}
