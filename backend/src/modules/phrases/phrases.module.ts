import { Module } from "@nestjs/common";

import { PhrasesController } from "./phrases.controller.js";
import { PhrasesService } from "./phrases.service.js";

/** The phrases speakers are asked to read, the commands among them following the sets (KEHOACH 10.5, 10.7). */
@Module({
  controllers: [PhrasesController],
  providers: [PhrasesService],
  exports: [PhrasesService],
})
export class PhrasesModule {}
