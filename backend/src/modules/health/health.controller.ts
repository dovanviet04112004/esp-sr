import { Controller, Get, HttpStatus, ServiceUnavailableException } from "@nestjs/common";
import { ApiOkResponse, ApiOperation, ApiProperty, ApiTags } from "@nestjs/swagger";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { Public } from "../../common/decorators/public.decorator.js";
import { PrismaService } from "../../database/prisma.service.js";
import { RedisService } from "../../database/redis.service.js";

// Redis queues a command for as long as it is down, so a probe without a deadline would hang the check that should fail.
const PROBE_TIMEOUT_MS = 2000;

async function answers(probe: PromiseLike<unknown>): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), PROBE_TIMEOUT_MS);
  });
  const settled = Promise.resolve(probe).then(
    () => true,
    () => false,
  );
  const answered = await Promise.race([settled, late]);
  clearTimeout(timer);
  return answered;
}

export class HealthView {
  @ApiProperty({
    enum: ["ok"],
    example: "ok",
    description: "Luôn là ok: một dịch vụ không trả lời thì thao tác trả 503 DEPENDENCY_DOWN",
  })
  status!: "ok";
}

/** The compose healthcheck and the move check wait on this (KEHOACH 10.13). */
@ApiTags("health")
@Public()
@Controller("health")
export class HealthController {
  constructor(
    private readonly db: PrismaService,
    private readonly redis: RedisService,
  ) {}

  @Get()
  @ApiOperation({
    summary: "Postgres và Redis có trả lời không",
    description:
      `Healthcheck của compose và phép kiểm chuyển máy chờ thao tác này. Mỗi dịch vụ có ${PROBE_TIMEOUT_MS / 1000} ` +
      "giây để trả lời; quá hạn tính là không trả lời.",
  })
  @ApiOkResponse({ type: HealthView, description: "Postgres và Redis đều trả lời" })
  @ApiErrors(HttpStatus.SERVICE_UNAVAILABLE)
  async check(): Promise<HealthView> {
    const [database, cache] = await Promise.all([
      answers(this.db.$queryRaw`SELECT 1`),
      answers(this.redis.client.ping()),
    ]);
    if (!database || !cache) {
      throw new ServiceUnavailableException("DEPENDENCY_DOWN");
    }
    return { status: "ok" };
  }
}
