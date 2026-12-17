import { Module } from "@nestjs/common";
import { EventEmitterModule } from "@nestjs/event-emitter";

import { configModule } from "./config/configuration.js";
import { DatabaseModule } from "./database/database.module.js";
import { ActivitiesModule } from "./modules/activities/activities.module.js";
import { AuditModule } from "./modules/audit/audit.module.js";
import { AuthModule } from "./modules/auth/auth.module.js";
import { BoardFilesModule } from "./modules/board-files/board-files.module.js";
import { CapturesModule } from "./modules/captures/captures.module.js";
import { ClaimsModule } from "./modules/claims/claims.module.js";
import { CommandsModule } from "./modules/commands/commands.module.js";
import { DatasetsModule } from "./modules/datasets/datasets.module.js";
import { DevicesModule } from "./modules/devices/devices.module.js";
import { NotificationsModule } from "./modules/notifications/notifications.module.js";
import { HealthModule } from "./modules/health/health.module.js";
import { MqttModule } from "./modules/mqtt/mqtt.module.js";
import { PhrasesModule } from "./modules/phrases/phrases.module.js";
import { RealtimeModule } from "./modules/realtime/realtime.module.js";
import { RecordingModule } from "./modules/recording/recording.module.js";
import { ImportsModule } from "./modules/imports/imports.module.js";
import { PackagesModule } from "./modules/packages/packages.module.js";
import { ProjectsModule } from "./modules/projects/projects.module.js";
import { ReleasesModule } from "./modules/releases/releases.module.js";
import { JobsModule } from "./modules/jobs/jobs.module.js";
import { SamplesModule } from "./modules/samples/samples.module.js";
import { SearchModule } from "./modules/search/search.module.js";
import { SensorsModule } from "./modules/sensors/sensors.module.js";
import { SpeakersModule } from "./modules/speakers/speakers.module.js";
import { SystemModule } from "./modules/system/system.module.js";
import { UsersModule } from "./modules/users/users.module.js";
import { VoicesModule } from "./modules/voices/voices.module.js";
import { QueueModule } from "./queue/queue.module.js";

@Module({
  imports: [
    configModule,
    EventEmitterModule.forRoot(),
    DatabaseModule,
    QueueModule,
    AuditModule,
    AuthModule,
    UsersModule,
    MqttModule,
    DevicesModule,
    CapturesModule,
    BoardFilesModule,
    SensorsModule,
    CommandsModule,
    ActivitiesModule,
    VoicesModule,
    ProjectsModule,
    ClaimsModule,
    SpeakersModule,
    PhrasesModule,
    SamplesModule,
    RecordingModule,
    DatasetsModule,
    PackagesModule,
    ImportsModule,
    NotificationsModule,
    SearchModule,
    JobsModule,
    ReleasesModule,
    RealtimeModule,
    SystemModule,
    HealthModule,
  ],
})
export class AppModule {}
