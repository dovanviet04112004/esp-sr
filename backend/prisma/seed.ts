import { readFile } from "node:fs/promises";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

import { commandSetSchema } from "../src/common/generated/command_set.js";

import { validateEnv } from "../src/config/env.schema.js";
import { normalEmail } from "../src/modules/auth/auth.types.js";
import { hashPassword } from "../src/modules/auth/password.js";

const DEFAULT_SET = new URL("../../contracts/commands/default_vi.json", import.meta.url);
const DEFAULT_SET_NAME = "Mặc định";

/** The first ADMIN, from SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD; once one is active this changes nothing (KEHOACH 10.14). */
async function seedAdmin(db: PrismaClient, email: string, password: string): Promise<void> {
  if ((await db.user.count({ where: { role: "ADMIN", active: true } })) > 0) {
    console.log("an active ADMIN exists; no ADMIN seeded");
    return;
  }
  const held = { role: "ADMIN" as const, active: true, passwordHash: await hashPassword(password) };
  await db.user.upsert({ where: { email }, create: { email, name: "Quản trị", ...held }, update: held });
  console.log(`ADMIN ${email} ready`);
}

/** The repo's default command set, while no set exists, so a fresh system has one to send (KEHOACH 10.5). */
async function seedCommandSet(db: PrismaClient): Promise<void> {
  if ((await db.commandSet.count()) > 0) {
    console.log("a command set exists; no set seeded");
    return;
  }
  const parsed = commandSetSchema.parse(JSON.parse(await readFile(DEFAULT_SET, "utf8")));
  await db.commandSet.create({
    data: {
      name: DEFAULT_SET_NAME,
      note: "contracts/commands/default_vi.json",
      items: {
        create: parsed.commands.map((one, position) => ({ position, commandId: one.id, text: one.text, response: one.response ?? null })),
      },
    },
  });
  console.log(`command set "${DEFAULT_SET_NAME}" ready, ${parsed.commands.length} commands`);
}

async function seed(): Promise<void> {
  const env = validateEnv();
  if (!env.SEED_ADMIN_EMAIL || !env.SEED_ADMIN_PASSWORD) {
    throw new Error("set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD in backend/.env");
  }
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: env.DATABASE_URL }) });
  try {
    await seedAdmin(db, normalEmail(env.SEED_ADMIN_EMAIL), env.SEED_ADMIN_PASSWORD);
    await seedCommandSet(db);
  } finally {
    await db.$disconnect();
  }
}

void seed().catch((error: unknown) => {
  console.error(String(error));
  process.exitCode = 1;
});
