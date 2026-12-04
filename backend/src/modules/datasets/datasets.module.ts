import { Module } from "@nestjs/common";

import { MinioService } from "../../common/storage/minio.service.js";
import { JobsModule } from "../jobs/jobs.module.js";
import { SpeakersModule } from "../speakers/speakers.module.js";
import { DatasetsController } from "./datasets.controller.js";
import { DatasetsService } from "./datasets.service.js";

/** Datasets frozen from accepted samples, their manifests, and the jobs that copy them to a worker (KEHOACH 10.9). */
@Module({
  imports: [JobsModule, SpeakersModule],
  controllers: [DatasetsController],
  providers: [DatasetsService, MinioService],
})
export class DatasetsModule {}
