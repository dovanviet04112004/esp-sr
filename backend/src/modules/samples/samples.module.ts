import { Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import { SpeechClient } from "../../common/speech.client.js";
import { MinioService } from "../../common/storage/minio.service.js";
import { SignedLinks } from "../../common/storage/signed-link.js";
import type { Env } from "../../config/env.schema.js";
import { SampleCheck } from "./sample-check.service.js";
import { SamplesController } from "./samples.controller.js";
import { SamplesService } from "./samples.service.js";

/** Samples: checked by ASR and CER against their phrase, heard through signed links, reviewed by people (KEHOACH 10.8). */
@Module({
  controllers: [SamplesController],
  providers: [
    SamplesService,
    SampleCheck,
    SpeechClient,
    MinioService,
    {
      provide: SignedLinks,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) =>
        new SignedLinks(config.get("JWT_ACCESS_SECRET", { infer: true }), config.get("SAMPLE_LINK_SECONDS", { infer: true })),
    },
  ],
  exports: [SamplesService],
})
export class SamplesModule {}
