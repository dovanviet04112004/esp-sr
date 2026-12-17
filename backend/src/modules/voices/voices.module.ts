import { Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import { SpeechClient } from "../../common/speech.client.js";
import { MinioService } from "../../common/storage/minio.service.js";
import { SignedLinks } from "../../common/storage/signed-link.js";
import type { Env } from "../../config/env.schema.js";
import { AuditModule } from "../audit/audit.module.js";
import { MqttModule } from "../mqtt/mqtt.module.js";
import { VoiceWorkerGuard } from "./voice-worker.guard.js";
import { VoicesController } from "./voices.controller.js";
import { VoicesService } from "./voices.service.js";

/** The boards' voice: lines for the voice container, clips in MinIO, chunks to boards (KEHOACH 10.17). */
@Module({
  imports: [AuditModule, MqttModule],
  controllers: [VoicesController],
  providers: [
    VoicesService,
    VoiceWorkerGuard,
    SpeechClient,
    MinioService,
    {
      provide: SignedLinks,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) =>
        new SignedLinks(config.get("JWT_ACCESS_SECRET", { infer: true }), config.get("CAPTURE_LINK_SECONDS", { infer: true })),
    },
  ],
  exports: [VoicesService],
})
export class VoicesModule {}
