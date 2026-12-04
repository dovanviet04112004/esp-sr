import { Module } from "@nestjs/common";

import { MinioService } from "../../common/storage/minio.service.js";
import { SamplesModule } from "../samples/samples.module.js";
import { SpeakersModule } from "../speakers/speakers.module.js";
import { BoardTakesService } from "./board-takes.service.js";
import { RecordingController } from "./recording.controller.js";
import { RecordingService } from "./recording.service.js";

/** Recording sessions and the samples a browser or a board sends into them (KEHOACH 10.7). */
@Module({
  imports: [SamplesModule, SpeakersModule],
  controllers: [RecordingController],
  providers: [RecordingService, BoardTakesService, MinioService],
  exports: [BoardTakesService],
})
export class RecordingModule {}
