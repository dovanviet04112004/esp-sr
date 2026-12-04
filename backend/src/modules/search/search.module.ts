import { Module } from "@nestjs/common";

import { CapturesModule } from "../captures/captures.module.js";
import { SearchController } from "./search.controller.js";
import { SearchService } from "./search.service.js";

/** The top bar's record search: read only, no table of its own, every kind inside the viewer's scope (KEHOACH 10.12). */
@Module({
  imports: [CapturesModule],
  controllers: [SearchController],
  providers: [SearchService],
})
export class SearchModule {}
