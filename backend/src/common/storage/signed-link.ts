import { createHmac, timingSafeEqual } from "node:crypto";

const MS_PER_S = 1000;
// Links take a key drawn from the access secret for this use alone, so a link never verifies as a token.
const KEY_LABEL = "esp-sr signed link";

/** Links to the api's own routes that open without a token until they expire (KEHOACH 10.14).
 *  Every link made in one window shares its expiry, so a browser reuses what it fetched with it.
 */
export class SignedLinks {
  private readonly key: Buffer;

  constructor(
    secret: string,
    private readonly windowS: number,
  ) {
    this.key = createHmac("sha256", secret).update(KEY_LABEL).digest();
  }

  /** The path with its expiry and signature, good for one to two windows from now. */
  sign(path: string, nowMs = Date.now()): string {
    const exp = this.expiry(nowMs);
    return `${path}?exp=${exp}&sig=${this.signature(path, exp)}`;
  }

  /** When a link signed at nowMs stops opening, in Unix seconds. */
  expiry(nowMs = Date.now()): number {
    return (Math.floor(nowMs / MS_PER_S / this.windowS) + 2) * this.windowS;
  }

  /** Seconds the link still opens for; 0 when it is expired or its signature is not this path's. */
  secondsLeft(path: string, exp: number, sig: string, nowMs = Date.now()): number {
    const left = Math.floor(exp - nowMs / MS_PER_S);
    if (!Number.isSafeInteger(exp) || left <= 0) {
      return 0;
    }
    const want = Buffer.from(this.signature(path, exp));
    const got = Buffer.from(sig);
    return got.length === want.length && timingSafeEqual(got, want) ? left : 0;
  }

  private signature(path: string, exp: number): string {
    return createHmac("sha256", this.key).update(`${path}\n${exp}`).digest("base64url");
  }
}
