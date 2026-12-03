import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

import { validateEnv } from "../src/config/env.schema.js";
import { normalEmail } from "../src/modules/auth/auth.types.js";
import { hashPassword } from "../src/modules/auth/password.js";

/** The first ADMIN, from SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD; once one is active the seed changes nothing (KEHOACH 10.14). */
async function seed(): Promise<void> {
  const env = validateEnv();
  if (!env.SEED_ADMIN_EMAIL || !env.SEED_ADMIN_PASSWORD) {
    throw new Error("set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD in backend/.env");
  }
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: env.DATABASE_URL }) });
  try {
    if ((await db.user.count({ where: { role: "ADMIN", active: true } })) > 0) {
      console.log("an active ADMIN exists; nothing seeded");
      return;
    }
    const email = normalEmail(env.SEED_ADMIN_EMAIL);
    const held = { role: "ADMIN" as const, active: true, passwordHash: await hashPassword(env.SEED_ADMIN_PASSWORD) };
    await db.user.upsert({ where: { email }, create: { email, name: "Quản trị", ...held }, update: held });
    console.log(`ADMIN ${email} ready`);
  } finally {
    await db.$disconnect();
  }
}

void seed().catch((error: unknown) => {
  console.error(String(error));
  process.exitCode = 1;
});
