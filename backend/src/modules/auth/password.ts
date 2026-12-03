import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";
import { promisify } from "node:util";

const derive = promisify(scrypt) as (
  secret: string,
  salt: Buffer,
  length: number,
  options: ScryptOptions,
) => Promise<Buffer>;

const SALT_BYTES = 16;
const KEY_BYTES = 64;
const SCHEME = "scrypt";
const MAX_MEM_BYTES = 64 * 1024 ** 2;

interface Cost {
  N: number;
  r: number;
  p: number;
}

// 16 MiB per hash, as face attendance rates it against OWASP's N=2^17, p=1.
const COST: Cost = { N: 2 ** 14, r: 8, p: 5 };

function costText(cost: Cost): string {
  return `N=${cost.N},r=${cost.r},p=${cost.p}`;
}

/** Hash a password for storage; the salt and the scrypt cost travel in the returned string. */
export async function hashPassword(plain: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await derive(plain, salt, KEY_BYTES, { ...COST, maxmem: MAX_MEM_BYTES });
  return `${SCHEME}$${costText(COST)}$${salt.toString("base64")}$${key.toString("base64")}`;
}

const DECOY = { cost: COST, salt: randomBytes(SALT_BYTES), key: randomBytes(KEY_BYTES) };

function parse(stored: string | undefined): { cost: Cost; salt: Buffer; key: Buffer } | null {
  const [scheme, cost, salt, key] = (stored ?? "").split("$");
  const found = /^N=(\d+),r=(\d+),p=(\d+)$/.exec(cost ?? "");
  if (scheme !== SCHEME || !found || !salt || !key) {
    return null;
  }
  return {
    cost: { N: Number(found[1]), r: Number(found[2]), p: Number(found[3]) },
    salt: Buffer.from(salt, "base64"),
    key: Buffer.from(key, "base64"),
  };
}

/** Whether a password matches a stored hash; no hash still costs one scrypt, so time names no account. */
export async function verifyPassword(plain: string, stored: string | undefined): Promise<boolean> {
  const held = parse(stored);
  const against = held ?? DECOY;
  const actual = await derive(plain, against.salt, against.key.length, { ...against.cost, maxmem: MAX_MEM_BYTES });
  return held !== null && timingSafeEqual(against.key, actual);
}
