import { Controller, Get, ServiceUnavailableException } from "@nestjs/common";
import { ApiOkResponse, ApiOperation, ApiProperty, ApiServiceUnavailableResponse, ApiTags } from "@nestjs/swagger";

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
  @ApiProperty({ enum: ["ok"], example: "ok", description: "Always ok: a dependency that does not answer gives 503" })
  status!: "ok";
}

/** The compose healthcheck and the move check wait on this (KEHOACH 10.13). */
@ApiTags("health")
@Controller("health")
export class HealthController {
  constructor(
    private readonly db: PrismaService,
    private readonly redis: RedisService,
  ) {}

  @Get()
  @ApiOperation({ summary: "Whether Postgres and Redis answer" })
  @ApiOkResponse({ type: HealthView })
  @ApiServiceUnavailableResponse({ description: "DEPENDENCY_DOWN" })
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
