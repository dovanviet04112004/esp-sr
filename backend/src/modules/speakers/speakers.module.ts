import { Module } from "@nestjs/common";

import { SpeakersController } from "./speakers.controller.js";
import { SpeakersService } from "./speakers.service.js";

/** People a board checks a command's voice against: the list on down/speakers, built from the board's own report (KEHOACH 3.17). */
@Module({
  controllers: [SpeakersController],
  providers: [SpeakersService],
})
export class SpeakersModule {}
