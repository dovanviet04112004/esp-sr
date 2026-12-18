import { Module } from "@nestjs/common";

import { PassagesService } from "./passages.service.js";
import { PhrasesController } from "./phrases.controller.js";
import { PhrasesService } from "./phrases.service.js";

/** The phrases speakers are asked to read, the commands among them following the sets, and the passages read to enrol
 *  a voice (KEHOACH 10.5, 10.7, 10.18). */
@Module({
  controllers: [PhrasesController],
  providers: [PhrasesService, PassagesService],
  exports: [PhrasesService, PassagesService],
})
export class PhrasesModule {}
