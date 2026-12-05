import { Module } from "@nestjs/common";

import { MinioService } from "../../common/storage/minio.service.js";
import { RegistryController } from "./registry.controller.js";
import { RegistryService } from "./registry.service.js";
import { SpeakersController } from "./speakers.controller.js";
import { SpeakersService } from "./speakers.service.js";

/** People: those who read samples, with their consents (KEHOACH 1.4), and the people a board checks a command's voice
 *  against, the list on down/speakers built from the board's own report (KEHOACH 3.17). */
@Module({
  controllers: [SpeakersController, RegistryController],
  providers: [SpeakersService, RegistryService, MinioService],
  exports: [RegistryService, SpeakersService],
})
export class SpeakersModule {}
