import { Module } from "@nestjs/common";

import { MinioService } from "../../common/storage/minio.service.js";
import { DetectLabelsController, PackagesController } from "./packages.controller.js";
import { PackagesService } from "./packages.service.js";

/** Detect packages uploaded from the web as one zip each, for the detect chain, and their classes' labels (KEHOACH 10.9). */
@Module({
  controllers: [PackagesController, DetectLabelsController],
  providers: [PackagesService, MinioService],
})
export class PackagesModule {}
