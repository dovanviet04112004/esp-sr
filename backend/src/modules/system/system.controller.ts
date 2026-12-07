import { Controller, Get, HttpCode, HttpStatus, Post } from "@nestjs/common";
import { ApiOkResponse, ApiOperation, ApiTags } from "@nestjs/swagger";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import { SystemHealthView, WatchedView } from "./dto/system.dto.js";
import { HealthWatch } from "./health-watch.service.js";
import { PROBE_TIMEOUT_MS, SystemService } from "./system.service.js";

@ApiTags("system")
@Roles("ADMIN")
@ApiErrors(HttpStatus.UNAUTHORIZED, HttpStatus.FORBIDDEN)
@Controller("system")
export class SystemController {
  constructor(
    private readonly system: SystemService,
    private readonly watcher: HealthWatch,
  ) {}

  @Get("health")
  @ApiOperation({
    summary: "Sức khoẻ của hệ: dịch vụ api cần, máy chạy job, hàng đợi job, ổ đĩa và board",
    description:
      `Chỉ đọc. Mỗi phép thử và mỗi lần đọc có ${PROBE_TIMEOUT_MS / 1000} giây; dịch vụ không trả lời thì DOWN và phần đọc ` +
      "từ nó là null, thao tác vẫn trả 200. Máy thôi báo quá WORKER_LOST_SECONDS là vắng. Ổ đĩa là ổ của MinIO, theo số đo " +
      "của chính MinIO.",
  })
  @ApiOkResponse({ type: SystemHealthView, description: "Tình trạng của hệ lúc đọc" })
  health(@CurrentViewer() viewer: Viewer): Promise<SystemHealthView> {
    return this.system.health(viewer);
  }

  @Post("health/watch")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Canh Sức khoẻ ngay: mở việc SYSTEM_ALERT cho mỗi phép thử xấu, đóng việc của phép thử đã tốt lại (KẾ HOẠCH §10.11)",
    description: "Như lượt canh mỗi HEALTH_WATCH_SECONDS; thông báo tới ADMIN qua chuông.",
  })
  @ApiOkResponse({ type: WatchedView, description: "Lúc vừa canh" })
  async watch(): Promise<WatchedView> {
    const at = new Date();
    await this.watcher.watch(at);
    return { watchedAt: at.toISOString() };
  }
}
