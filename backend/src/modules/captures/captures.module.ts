import { Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import { SpeechClient } from "../../common/speech.client.js";
import { MinioService } from "../../common/storage/minio.service.js";
import { SignedLinks } from "../../common/storage/signed-link.js";
import type { Env } from "../../config/env.schema.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { RecordingModule } from "../recording/recording.module.js";
import { SensorsModule } from "../sensors/sensors.module.js";
import { SpeakersModule } from "../speakers/speakers.module.js";
import { CaptureIntake } from "./capture-intake.service.js";
import { CapturesController } from "./captures.controller.js";
import { CapturesService } from "./captures.service.js";
import { NoteSpeakersService } from "./note-speakers.service.js";
import { TranscribeService } from "./transcribe.service.js";

/** Board C's captures: in from the MQTT bridge, out to the Ảnh pages and the search, each note's words and speaker
 *  (KEHOACH 10.6, 10.8, 10.12, 10.18). */
@Module({
  imports: [RecordingModule, NotificationsModule, SensorsModule, SpeakersModule],
  controllers: [CapturesController],
  providers: [
    CaptureIntake,
    CapturesService,
    TranscribeService,
    NoteSpeakersService,
    SpeechClient,
    MinioService,
    {
      provide: SignedLinks,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) =>
        new SignedLinks(config.get("JWT_ACCESS_SECRET", { infer: true }), config.get("CAPTURE_LINK_SECONDS", { infer: true })),
    },
  ],
  exports: [CapturesService],
})
export class CapturesModule {}
