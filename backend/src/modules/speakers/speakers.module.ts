import { Module } from "@nestjs/common";

import { SpeakerClient } from "../../common/speaker.client.js";
import { MinioService } from "../../common/storage/minio.service.js";
import { RegistryController } from "./registry.controller.js";
import { RegistryService } from "./registry.service.js";
import { SpeakersController } from "./speakers.controller.js";
import { SpeakersService } from "./speakers.service.js";
import { VoiceprintsService } from "./voiceprints.service.js";

/** People: those who read samples, with their consents (KEHOACH 1.4), the people a board checks a command's voice
 *  against, the list on down/speakers built from the board's own report (KEHOACH 3.17), and their voiceprints on the
 *  server path (KEHOACH 10.18). */
@Module({
  controllers: [SpeakersController, RegistryController],
  providers: [SpeakersService, RegistryService, VoiceprintsService, SpeakerClient, MinioService],
  exports: [RegistryService, SpeakersService, VoiceprintsService, SpeakerClient],
})
export class SpeakersModule {}
