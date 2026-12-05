import { Module } from "@nestjs/common";

import { MinioService } from "../../common/storage/minio.service.js";
import { SamplesModule } from "../samples/samples.module.js";
import { SpeakersModule } from "../speakers/speakers.module.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { BoardWorkService } from "./board-work.service.js";
import { RecordersController } from "./recorders.controller.js";
import { RecordingController } from "./recording.controller.js";
import { RecordingService } from "./recording.service.js";

/** Recording sessions, the samples a browser sends into them, and the work given to boards (KEHOACH 10.7). */
@Module({
  imports: [SamplesModule, SpeakersModule, NotificationsModule],
  controllers: [RecordingController, RecordersController],
  providers: [RecordingService, BoardWorkService, MinioService],
  exports: [BoardWorkService],
})
export class RecordingModule {}
