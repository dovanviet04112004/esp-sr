import { Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import { MinioService } from "../../common/storage/minio.service.js";
import { SignedLinks } from "../../common/storage/signed-link.js";
import type { Env } from "../../config/env.schema.js";
import { SensorsModule } from "../sensors/sensors.module.js";
import { BoardFilesController } from "./board-files.controller.js";
import { BoardFilesService } from "./board-files.service.js";

/** Closed card files the boards send over up/file: the raw positioning log and the track (KEHOACH 3.20). */
@Module({
  imports: [SensorsModule],
  controllers: [BoardFilesController],
  providers: [
    BoardFilesService,
    MinioService,
    {
      provide: SignedLinks,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) =>
        new SignedLinks(config.get("JWT_ACCESS_SECRET", { infer: true }), config.get("CAPTURE_LINK_SECONDS", { infer: true })),
    },
  ],
})
export class BoardFilesModule {}
