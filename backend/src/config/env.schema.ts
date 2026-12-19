import { z } from "zod";

// The one shape ttlToMs and jsonwebtoken read alike; a bare number is seconds to one and milliseconds to the other.
const TOKEN_TTL = /^[1-9]\d*[smhd]$/;
const PUBLISHER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}:[0-9a-f]{64}$/;
// No dot, so a batch token never takes the shape of a ticket; 128 fits net_mqtt's password buffer.
const BATCH_TOKEN = /^[A-Za-z0-9_-]{32,128}$/;
// A P-256 key pair in base64url as web-push generates it: the 65-byte public point, the 32-byte private scalar.
const VAPID_PUBLIC = /^[A-Za-z0-9_-]{87}$/;
const VAPID_PRIVATE = /^[A-Za-z0-9_-]{43}$/;
const VAPID_CONTACT = /^(mailto:\S+@\S+|https:\/\/\S+)$/;

export const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().positive().default(3001),
    DATABASE_URL: z.string().min(1),
    REDIS_URL: z.string().min(1),
    // Object storage of job logs, samples and images (KEHOACH 10.2); unset, every route that reads it answers DEPENDENCY_DOWN.
    MINIO_URL: z.preprocess((held) => held || undefined, z.string().url().optional()),
    MINIO_ACCESS_KEY: z.string().optional(),
    MINIO_SECRET_KEY: z.string().optional(),
    // The largest release file taken: models_0 of the S3, the biggest slot an OTA writes (KEHOACH 6.1).
    RELEASE_MAX_BYTES: z.coerce.number().int().positive().default(8_388_608),
    // The largest detect package taken, zipped and unzipped alike, since its images barely compress (KEHOACH 10.9).
    PACKAGE_MAX_BYTES: z.coerce.number().int().min(1_048_576).default(4_294_967_296),
    // The largest corpus zip an import takes, zipped and unzipped alike (KEHOACH 10.9).
    IMPORT_MAX_BYTES: z.coerce.number().int().min(1_048_576).default(10_737_418_240),
    // The most journal notes one Đóng gói ghi chú takes; a longer stretch is packed by narrower dates (KEHOACH 10.9).
    NOTES_PACK_MAX: z.coerce.number().int().min(1).max(65_000).default(5000),
    // How long a capture order waits for the board's answer: a picture, a refusal or a failed camera (KEHOACH 10.6).
    CAPTURE_ANSWER_SECONDS: z.coerce.number().int().min(1).max(60).default(15),
    // How long a new settings password waits for the board to say it kept it; past it the old one stays (KEHOACH 10.7).
    CONFIG_ANSWER_SECONDS: z.coerce.number().int().min(1).max(60).default(10),
    // How long one request's body may keep arriving, so a package upload over a slow link finishes (KEHOACH 10.9).
    REQUEST_TIMEOUT_S: z.coerce.number().int().min(60).max(86_400).default(1800),
    // The machines that send releases, name:sha256 of each one's WORKER_API_TOKEN; none turns sending off (KEHOACH 10.10).
    RELEASE_PUBLISHERS: z
      .string()
      .default("")
      .transform((held) => held.split(",").map((one) => one.trim()).filter((one) => one !== ""))
      .refine((pairs) => pairs.every((one) => PUBLISHER.test(one)), "RELEASE_PUBLISHERS holds name:sha256 pairs, comma-separated")
      .transform((pairs) => pairs.map((one) => ({ name: one.slice(0, one.lastIndexOf(":")), digest: one.slice(one.lastIndexOf(":") + 1) })))
      .refine(
        (rows) => new Set(rows.map((one) => one.name)).size === rows.length && new Set(rows.map((one) => one.digest)).size === rows.length,
        "RELEASE_PUBLISHERS names each machine and each token once",
      ),
    // A RUNNING job whose worker has not beaten for this long is failed as WORKER_LOST; a worker silent this long is gone.
    WORKER_LOST_SECONDS: z.coerce.number().int().min(10).max(3600).default(120),
    // The Sức khoẻ page calls MinIO's disk nearly full below this share free (KEHOACH 10.12).
    DISK_FREE_MIN_PCT: z.coerce.number().int().min(1).max(90).default(10),
    // A capture's picture or voice note claiming more is refused chunk by chunk: a 30 s note is ~0.96 MB (KEHOACH 10.6).
    CAPTURE_FILE_MAX_BYTES: z.coerce.number().int().min(65_536).default(4_194_304),
    // A signed link to a capture's picture or note lasts from one to two of these windows (KEHOACH 10.14).
    CAPTURE_LINK_SECONDS: z.coerce.number().int().min(60).max(86_400).default(3600),
    // Where a board reaches the api for an update image, as http://<LAN IP>:8080/api; unset, no board is offered one (KEHOACH 10.10).
    BOARD_API_URL: z.preprocess((held) => held || undefined, z.string().url().max(100).optional()),
    // An update link opens for one to two of these windows; a board left in the recovery app past it is offered again.
    RELEASE_LINK_SECONDS: z.coerce.number().int().min(300).max(86_400).default(3600),
    // An offered board that has not answered counts as busy this long, and a second offer to it waits (KEHOACH 10.10).
    OTA_WAIT_SECONDS: z.coerce.number().int().min(30).max(3600).default(300),
    // A board in the recovery app this long is stuck, and staff get the work (KEHOACH 10.10).
    OTA_STUCK_MINUTES: z.coerce.number().int().min(5).max(1440).default(30),
    // The Redis key prefix of every BullMQ queue; e2e suites take their own, so they never work the deployed api's queues.
    QUEUE_PREFIX: z.string().regex(/^[a-z0-9_-]{1,32}$/).default("bull"),
    // The asr service (KEHOACH 10.8); unset, no recording is sent to it and notes stay without words.
    ASR_URL: z.preprocess((held) => held || undefined, z.string().url().optional()),
    // How long one recording may take the asr service; a 30 s note takes about as long on a laptop CPU.
    ASR_TIMEOUT_SECONDS: z.coerce.number().int().min(10).max(3600).default(900),
    // Notes still without words are queued again this often, so an asr service that was down catches up.
    TRANSCRIBE_SWEEP_SECONDS: z.coerce.number().int().min(60).max(86_400).default(600),
    // The align service (KEHOACH 10.8); unset, words keep the asr service's times and a subtitle correction is refused.
    ALIGN_URL: z.preprocess((held) => held || undefined, z.string().url().optional()),
    // How long one alignment may take; the aligner reads the whole recording, ~15 s for a 30 s note on a laptop CPU.
    ALIGN_TIMEOUT_SECONDS: z.coerce.number().int().min(10).max(3600).default(180),
    // The speaker service (KEHOACH 10.18); unset, no voiceprint is made and notes are told no speaker.
    SPEAKER_URL: z.preprocess((held) => held || undefined, z.string().url().optional()),
    // How long one recording may take the speaker service; a 30 s note takes about 1.2 s on a laptop CPU.
    SPEAKER_TIMEOUT_SECONDS: z.coerce.number().int().min(10).max(3600).default(120),
    // A note's best cosine to a voiceprint of its board's people from this up names that person (KEHOACH 10.18): above
    // every stranger on clean long speech, well under the person (measurements/speaker.md 8.3); board notes to come.
    NOTE_SPEAKER_MIN_SCORE: z.coerce.number().min(-1).max(1).default(0.6),
    // The voice container's token (KEHOACH 10.17); unset, its routes answer VOICE_WORKER_OFF and new lines wait unspoken.
    VOICE_WORKER_TOKEN: z.preprocess((held) => held || undefined, z.string().min(32).optional()),
    // A sample longer than this is refused on upload: a phrase is said in a few seconds (KEHOACH 10.7).
    SAMPLE_MAX_SECONDS: z.coerce.number().int().min(2).max(60).default(10),
    // The reading styles and takes a recording session asks by default; Giao thu and a browser session choose their own.
    SAMPLE_STYLES: z
      .string()
      .regex(/^(NORMAL|LOUD|SOFT|LOW_PITCH|HIGH_PITCH|FAR|NEAR)(,(NORMAL|LOUD|SOFT|LOW_PITCH|HIGH_PITCH|FAR|NEAR))*$/)
      .default("NORMAL,LOUD,SOFT,FAR,NEAR"),
    SAMPLE_TAKES: z.coerce.number().int().min(1).max(10).default(1),
    // A sample's CER up to the first is accepted, from the second rejected, between waits for a person (KEHOACH 10.8);
    // both stand until labelled samples are scored.
    SAMPLE_ACCEPT_CER: z.coerce.number().min(0).max(1).default(0.2),
    SAMPLE_REJECT_CER: z.coerce.number().min(0).max(1).default(0.5),
    // A sample's audio link opens for one to two of these windows.
    SAMPLE_LINK_SECONDS: z.coerce.number().int().min(60).max(86_400).default(3600),
    // How long each growing table keeps its rows, and how often the job runs that drops whole expired months,
    // deletes expired rows and makes next month's partitions ahead (KEHOACH 10.5).
    TELEMETRY_KEEP_DAYS: z.coerce.number().int().min(1).max(3650).default(90),
    EVENT_KEEP_DAYS: z.coerce.number().int().min(1).max(3650).default(90),
    SENSOR_KEEP_DAYS: z.coerce.number().int().min(1).max(3650).default(90),
    KEEP_SWEEP_SECONDS: z.coerce.number().int().min(60).max(86_400).default(3600),
    // How often the notification sweep opens and closes what no message wakes: offline boards, waiting samples (KEHOACH 10.11).
    NOTICE_SWEEP_SECONDS: z.coerce.number().int().min(10).max(3600).default(60),
    // Days a notification row stays once read or once its work closed; open work and its rows stay.
    NOTICE_KEEP_DAYS: z.coerce.number().int().min(1).max(3650).default(180),
    // The thresholds of the built-in kinds (KEHOACH 10.11): a board offline this long, a board reporting without a GPS
    // position this long, the lowest internal RAM a board may reach, a sample waiting for a person this long, and a
    // capture waiting for its files this long.
    NOTICE_OFFLINE_MINUTES: z.coerce.number().int().min(1).max(10_080).default(30),
    NOTICE_GPS_LOST_MINUTES: z.coerce.number().int().min(1).max(10_080).default(30),
    NOTICE_RAM_MIN_KIB: z.coerce.number().int().min(1).max(512).default(4),
    NOTICE_REVIEW_WAIT_HOURS: z.coerce.number().int().min(1).max(720).default(24),
    NOTICE_CAPTURE_STUCK_HOURS: z.coerce.number().int().min(1).max(720).default(6),
    // Past this long after the shutter a picture that falls short is not worth telling its owner to take again (KEHOACH 10.11).
    NOTICE_RETAKE_MINUTES: z.coerce.number().int().min(1).max(1440).default(10),
    // How often the api reads its own health for the ADMIN's bell, on a timer of the process so a dead Redis is told too.
    HEALTH_WATCH_SECONDS: z.coerce.number().int().min(10).max(3600).default(60),
    // Web push (KEHOACH 10.11): no key pair turns it off and the bell still works; with one, a real contact is required.
    VAPID_PUBLIC_KEY: z.preprocess((held) => held || undefined, z.string().regex(VAPID_PUBLIC, "VAPID_PUBLIC_KEY is the base64url public key").optional()),
    VAPID_PRIVATE_KEY: z.preprocess((held) => held || undefined, z.string().regex(VAPID_PRIVATE, "VAPID_PRIVATE_KEY is the base64url private key").optional()),
    VAPID_SUBJECT: z.preprocess((held) => held || undefined, z.string().regex(VAPID_CONTACT, "VAPID_SUBJECT is a mailto: address or an https: URL").optional()),
    // The push services a browser's subscription may name; a leading dot takes the subdomains (KEHOACH 10.14).
    PUSH_ENDPOINT_HOSTS: z
      .string()
      .default("fcm.googleapis.com,updates.push.services.mozilla.com,.push.apple.com,.notify.windows.com")
      .transform((held) => held.split(",").map((one) => one.trim().toLowerCase()).filter((one) => one !== "")),
    // How long pushes to ADMIN and ENGINEER gather into one "N new" push; 0 sends each at once, CRITICAL never waits.
    NOTICE_PUSH_GATHER_SECONDS: z.coerce.number().int().min(0).max(3600).default(120),
    // The shares of a dataset's speakers that go to val and test when the form leaves them empty (KEHOACH 1.3, 10.9).
    DATASET_VAL_SHARE: z.coerce.number().min(0).max(0.5).default(0.1),
    DATASET_TEST_SHARE: z.coerce.number().min(0).max(1).default(0.2),
    CORS_ORIGIN: z.string().min(1).default("http://localhost:3000"),
    // The server clock is UTC, so this decides where a day in a filter begins and ends (KEHOACH 10.12).
    APP_TIMEZONE: z
      .string()
      .min(1)
      .default("Asia/Ho_Chi_Minh")
      .refine((zone) => {
        try {
          new Intl.DateTimeFormat("en", { timeZone: zone });
          return true;
        } catch {
          return false;
        }
      }, "APP_TIMEZONE must be an IANA zone name"),

    JWT_ACCESS_SECRET: z.string().min(32),
    JWT_REFRESH_SECRET: z.string().min(32),
    JWT_ACCESS_TTL: z.string().regex(TOKEN_TTL, "JWT_ACCESS_TTL must be a whole number and one of s, m, h, d").default("15m"),
    JWT_REFRESH_TTL: z.string().regex(TOKEN_TTL, "JWT_REFRESH_TTL must be a whole number and one of s, m, h, d").default("30d"),
    // Only behind TLS: the LAN demo serves plain HTTP, where a secure cookie never comes back (KEHOACH 10.14).
    COOKIE_SECURE: z
      .enum(["true", "false"])
      .default("false")
      .transform((held) => held === "true"),
    SESSIONS_PER_USER: z.coerce.number().int().positive().default(10),
    // Misses on one name from one address lock it there; from every address together, LOGIN_NAME_MISSES lock it everywhere.
    LOGIN_LOCK_AFTER: z.coerce.number().int().min(3).max(100).default(10),
    LOGIN_NAME_MISSES: z.coerce.number().int().min(3).max(1000).default(30),
    LOGIN_LOCK_MINUTES: z.coerce.number().int().positive().max(1440).default(15),
    LOGIN_IP_MISSES: z.coerce.number().int().min(3).default(50),
    // Requests one signed-in account may send a minute, and calls of each @Heavy() route apart (KEHOACH 10.14).
    RATE_ACCOUNT_PER_MINUTE: z.coerce.number().int().min(60).default(600),
    RATE_HEAVY_PER_MINUTE: z.coerce.number().int().min(5).default(60),
    // Traefik stands in front, so the client's address is one hop back.
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(4).default(0),
    API_DOCS: z.enum(["open", "admin", "off"]).optional(),
    // No MQTT_URL leaves the bridge to the boards off, as in CI, where no broker runs (KEHOACH 10.6).
    MQTT_URL: z.string().url().optional(),
    MQTT_USERNAME: z.string().min(1).default("svc-api"),
    MQTT_PASSWORD: z.string().min(1).optional(),
    MQTT_CLIENT_ID: z.string().min(1).optional(),
    // The broker's REST api, which forgets cached logins and closes a board's session when its ticket goes (KEHOACH 10.6).
    EMQX_API_URL: z.preprocess((held) => held || undefined, z.string().url().optional()),
    EMQX_API_USERNAME: z.string().min(1).default("admin"),
    EMQX_API_PASSWORD: z.preprocess((held) => held || undefined, z.string().min(1).optional()),
    // A board's broker ticket: the key that signs it, how long it lives, how near its end a board online gets the next.
    BOARD_TICKET_SECRET: z.string().min(32),
    BOARD_TICKET_DAYS: z.coerce.number().int().min(2).max(3650).default(365),
    BOARD_TICKET_RENEW_DAYS: z.coerce.number().int().min(1).max(3649).default(30),
    // The batch tokens firmware images carry for boards without a ticket, comma-separated; none admits tickets only.
    BOARD_BATCH_TOKENS: z
      .string()
      .default("")
      .transform((held) => held.split(",").map((one) => one.trim()).filter((one) => one !== ""))
      .refine((tokens) => tokens.every((one) => BATCH_TOKEN.test(one)), "BOARD_BATCH_TOKENS holds 32 to 128 letters, digits, _ or -, comma-separated"),
    // Where people reach the web, which a claim link is built on; unset, the first CORS origin stands in (KEHOACH 10.6).
    WEB_PUBLIC_URL: z.preprocess((held) => held || undefined, z.string().url().optional()),
    CLAIM_CODE_MINUTES: z.coerce.number().int().min(1).max(60).default(10),
    CLAIM_LINK_HOURS: z.coerce.number().int().min(1).max(168).default(72),
    CLAIM_ASK_SECONDS: z.coerce.number().int().min(1).max(300).default(5),
    // Read only by prisma/seed.ts, which makes the first ADMIN from them.
    SEED_ADMIN_EMAIL: z.email().optional(),
    SEED_ADMIN_PASSWORD: z.string().min(10).max(128).optional(),
  })
  .superRefine((env, ctx) => {
    // One secret under both kinds of token lets a refresh token pass as an access token.
    if (env.MQTT_URL && !env.MQTT_PASSWORD) {
      ctx.addIssue({ code: "custom", path: ["MQTT_PASSWORD"], message: "MQTT_PASSWORD is required when MQTT_URL is set" });
    }
    if (env.JWT_ACCESS_SECRET === env.JWT_REFRESH_SECRET) {
      ctx.addIssue({ code: "custom", path: ["JWT_REFRESH_SECRET"], message: "JWT_REFRESH_SECRET must differ from JWT_ACCESS_SECRET" });
    }
    // A ticket signed with a login secret would pass as a session token, and the other way round.
    if (env.BOARD_TICKET_SECRET === env.JWT_ACCESS_SECRET || env.BOARD_TICKET_SECRET === env.JWT_REFRESH_SECRET) {
      ctx.addIssue({ code: "custom", path: ["BOARD_TICKET_SECRET"], message: "BOARD_TICKET_SECRET must differ from the JWT secrets" });
    }
    if (env.BOARD_TICKET_RENEW_DAYS >= env.BOARD_TICKET_DAYS) {
      ctx.addIssue({ code: "custom", path: ["BOARD_TICKET_RENEW_DAYS"], message: "BOARD_TICKET_RENEW_DAYS must be below BOARD_TICKET_DAYS" });
    }
    // Without the broker api a removed ticket keeps its session until the board drops it (KEHOACH 10.6).
    for (const key of ["EMQX_API_URL", "EMQX_API_PASSWORD"] as const) {
      if (env.NODE_ENV === "production" && env[key] === undefined) {
        ctx.addIssue({ code: "custom", path: [key], message: `${key} is required when NODE_ENV is production` });
      }
    }
    if (env.LOGIN_NAME_MISSES <= env.LOGIN_LOCK_AFTER) {
      ctx.addIssue({ code: "custom", path: ["LOGIN_NAME_MISSES"], message: "LOGIN_NAME_MISSES must be above LOGIN_LOCK_AFTER" });
    }
    if (env.SAMPLE_ACCEPT_CER >= env.SAMPLE_REJECT_CER) {
      ctx.addIssue({ code: "custom", path: ["SAMPLE_REJECT_CER"], message: "SAMPLE_REJECT_CER must be above SAMPLE_ACCEPT_CER" });
    }
    if (env.DATASET_VAL_SHARE + env.DATASET_TEST_SHARE > 1) {
      ctx.addIssue({ code: "custom", path: ["DATASET_TEST_SHARE"], message: "DATASET_VAL_SHARE and DATASET_TEST_SHARE add up to at most 1" });
    }
    if ((env.VAPID_PUBLIC_KEY === undefined) !== (env.VAPID_PRIVATE_KEY === undefined)) {
      ctx.addIssue({ code: "custom", path: ["VAPID_PRIVATE_KEY"], message: "VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are set together or not at all" });
    }
    if (env.VAPID_PUBLIC_KEY !== undefined && env.VAPID_SUBJECT === undefined) {
      ctx.addIssue({ code: "custom", path: ["VAPID_SUBJECT"], message: "VAPID_SUBJECT is required when the VAPID keys are set" });
    }
  })
  .transform((env) => ({
    ...env,
    API_DOCS: env.API_DOCS ?? (env.NODE_ENV === "production" ? ("admin" as const) : ("open" as const)),
    // A persistent session keeps QoS 1 messages across a restart; tests open a clean one each, so they never share it.
    MQTT_CLIENT_ID: env.MQTT_CLIENT_ID ?? (env.NODE_ENV === "test" ? undefined : "svc-api"),
    WEB_PUBLIC_URL: (env.WEB_PUBLIC_URL ?? env.CORS_ORIGIN.split(",")[0] ?? "").replace(/\/+$/, ""),
    BOARD_API_URL: env.BOARD_API_URL?.replace(/\/+$/, ""),
    EMQX_API_URL: env.EMQX_API_URL?.replace(/\/+$/, ""),
  }));

export type Env = z.output<typeof envSchema>;

/** The environment checked once at boot; the one place process.env is read (KEHOACH 4.10). */
export function validateEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (parsed.success) {
    return parsed.data;
  }
  const faults = parsed.error.issues
    .map((issue) => `  ${issue.path.join(".") || "(root)"}: ${issue.message}`)
    .join("\n");
  throw new Error(`environment is not usable:\n${faults}`);
}
