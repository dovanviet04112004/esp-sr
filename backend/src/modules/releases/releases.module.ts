import { Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import { MinioService } from "../../common/storage/minio.service.js";
import { SignedLinks } from "../../common/storage/signed-link.js";
import type { Env } from "../../config/env.schema.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { ReleasesController, ReleasesPublishController } from "./releases.controller.js";
import { ReleasesService } from "./releases.service.js";
import { ReleaseImageController, ReleaseRolloutController, RolloutsController } from "./rollouts.controller.js";
import { RolloutsService } from "./rollouts.service.js";

/** Firmware and models images machines send for OTA: checked, kept in MinIO, listed for people, offered to boards (KEHOACH 10.10). */
@Module({
  imports: [NotificationsModule],
  controllers: [ReleasesController, ReleasesPublishController, ReleaseRolloutController, RolloutsController, ReleaseImageController],
  providers: [
    ReleasesService,
    RolloutsService,
    MinioService,
    {
      provide: SignedLinks,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) =>
        new SignedLinks(config.get("JWT_ACCESS_SECRET", { infer: true }), config.get("RELEASE_LINK_SECONDS", { infer: true })),
    },
  ],
})
export class ReleasesModule {}
