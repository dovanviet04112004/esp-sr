import { Module } from "@nestjs/common";

import { MinioService } from "../../common/storage/minio.service.js";
import { SamplesModule } from "../samples/samples.module.js";
import { SpeakersModule } from "../speakers/speakers.module.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { BoardWorkService } from "./board-work.service.js";
import { EnrolService } from "./enrol.service.js";
import { RecordersController } from "./recorders.controller.js";
import { RecordingController } from "./recording.controller.js";
import { RecordingService } from "./recording.service.js";
import { WorkController } from "./work.controller.js";

/** Recording sessions, the samples a browser sends into them, the work given to boards, the people kept on a board's
 *  page to record it, and their voice enrolments there (KEHOACH 10.7, 10.18). */
@Module({
  imports: [SamplesModule, SpeakersModule, NotificationsModule],
  controllers: [RecordingController, WorkController, RecordersController],
  providers: [RecordingService, BoardWorkService, EnrolService, MinioService],
  exports: [BoardWorkService],
})
export class RecordingModule {}
