import { Module } from "@nestjs/common";

import { MinioService } from "../../common/storage/minio.service.js";
import { ReleasesController, ReleasesPublishController } from "./releases.controller.js";
import { ReleasesService } from "./releases.service.js";

/** Firmware and models images machines send for OTA: checked, kept in MinIO, listed for people (KEHOACH 10.10). */
@Module({
  controllers: [ReleasesController, ReleasesPublishController],
  providers: [ReleasesService, MinioService],
})
export class ReleasesModule {}
