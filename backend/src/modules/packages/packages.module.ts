import { Module } from "@nestjs/common";

import { MinioService } from "../../common/storage/minio.service.js";
import { PackagesController } from "./packages.controller.js";
import { PackagesService } from "./packages.service.js";

/** Detect packages uploaded from the web as one zip each, for the detect chain (KEHOACH 10.9). */
@Module({
  controllers: [PackagesController],
  providers: [PackagesService, MinioService],
})
export class PackagesModule {}
