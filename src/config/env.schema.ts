/**
 * JSON Schema used by @fastify/env to validate required environment
 * variables. If a required value is missing at boot, the app fails fast
 * instead of starting in a half-configured state.
 */
export const envSchema = {
  type: "object",
  required: [
    "NODE_ENV",
    "PORT",
    "JWT_SECRET",
    "COOKIE_SECRET",
    "DATABASE_URL",
    "OTP_PEPPER",
    "GOOGLE_CLIENT_ID",
    "ENCRYPTION_KEY",
  ],
  properties: {
    NODE_ENV: {
      type: "string",
      enum: ["development", "test", "production"],
      default: "development",
    },
    PORT: {
      type: "number",
      default: 4000,
    },
    LOG_LEVEL: {
      type: "string",
      default: "info",
    },
    // Behind a reverse proxy (staging/prod), `request.ip` must be the real
    // client via X-Forwarded-For — required for correct per-IP rate limiting.
    // `false` trusts none; a comma-separated list of addresses, CIDRs or the
    // names `loopback`/`uniquelocal` only those (#241); `true` every hop, which
    // lets a caller choose its address unless the edge overwrites
    // X-Forwarded-For. A count of hops is refused (see `config/trust-proxy.ts`).
    TRUST_PROXY: {
      type: "string",
      default: "false",
    },
    // Whether to expose the Swagger UI at /docs. On by default (dev/staging);
    // set false to hide the docs in production.
    DOCS_ENABLED: {
      type: "boolean",
      default: true,
    },
    // Whether `/health` names the running version (M74 T74.5). Off by default,
    // so an anonymous caller learns nothing that fingerprints the build; the
    // commit is never public. A developer reads both at /admin/system/info.
    EXPOSE_VERSION: {
      type: "boolean",
      default: false,
    },
    // The bearer token that turns `GET /metrics` on (B7). Unset: the route
    // answers 404 and nothing is measured; an empty value counts as unset (a
    // stack passes it empty). The length is checked by `metricsPlugin`, which
    // refuses a short one at boot: `openssl rand -hex 24` makes a good one.
    METRICS_TOKEN: { type: "string" },
    // Which modules this instance runs, comma-separated (M70 T70.3, D70.2).
    // Unset: every module. The value itself is checked by
    // `resolveModuleSelection` (`src/modules/selection.ts`), which names the fix.
    QUARKINO_MODULES: {
      type: "string",
    },
    // A directory of the operator's languages (M72 T72.6): one folder per
    // locale, with its `locale.json` and a catalogue per unit. Unset: the
    // kernel's and the modules' own. Its entries are checked by
    // `readLocalesDirectory` (`src/i18n/locales-directory.ts`), which names each.
    QUARKINO_LOCALES_DIR: {
      type: "string",
    },

    // Security / session — the secrets carry a minimum length so a weak or
    // empty value fails fast at boot instead of silently weakening auth.
    // Generate with: openssl rand -hex 32 (64 chars).
    JWT_SECRET: { type: "string", minLength: 32 },
    COOKIE_SECRET: { type: "string", minLength: 32 },
    ACCESS_TOKEN_TTL: { type: "string", default: "15m" },
    REFRESH_TOKEN_TTL: { type: "string", default: "30d" },
    COOKIE_DOMAIN: { type: "string", default: "localhost" },
    // SameSite policy for the auth cookies. "lax" (default) requires the
    // frontend to be same-site with the API. Set "none" to allow a cross-site
    // frontend (a different registrable domain) — the browser then forces
    // Secure, so the API must be on HTTPS. "strict" is available too.
    COOKIE_SAMESITE: {
      type: "string",
      enum: ["lax", "strict", "none"],
      default: "lax",
    },
    // HMAC pepper for hashing OTP codes (see src/utils/crypto.ts) — separate
    // from JWT_SECRET on purpose, principle of key separation.
    OTP_PEPPER: { type: "string", minLength: 32 },
    // Symmetric key for encrypting stored secrets at rest (e.g. notification
    // channel SMTP passwords — see src/lib/crypto/secret-box.ts). 32 raw bytes,
    // base64-encoded (44 chars). Generate with: openssl rand -base64 32.
    // Separate from the auth secrets on purpose (key separation); losing it
    // makes every stored secret unrecoverable.
    ENCRYPTION_KEY: { type: "string", minLength: 43 },

    // Test phone numbers with a fixed sign-in code, for a staging instance
    // (src/config/sms-test-numbers.ts): "+<number>=<code>" pairs, comma
    // separated. No text is sent to them. Refused at boot in production.
    SMS_TEST_NUMBERS: { type: "string" },

    // CORS
    CORS_ORIGIN: { type: "string", default: "http://localhost:3000" },

    // Public base URL of THIS API, used to build links emailed to users
    // (e.g. the newsletter double-opt-in confirmation link).
    PUBLIC_APP_URL: { type: "string", default: "http://localhost:4000" },

    // Public base URL of the admin panel, where the password-reset link lands.
    // Unset: the link is built from PUBLIC_APP_URL, as when the panel is served
    // by the same origin as the API.
    ADMIN_APP_URL: { type: "string" },

    // Public base URL of the storefront (frontend). The newsletter confirm
    // endpoint redirects here after processing, so the shopper lands on a
    // branded page instead of raw JSON.
    PUBLIC_WEB_URL: { type: "string", default: "http://localhost:3000" },

    // Optional Reply-To for outgoing email (falls back to EMAIL_FROM).
    EMAIL_REPLY_TO: { type: "string", default: "" },

    // Database
    DATABASE_URL: { type: "string" },
    // How long PostgreSQL lets a statement, a wait for a lock and an idle
    // transaction of the API and the worker go on; 0 is no limit
    // (`src/database/session-limits.ts`, which reads them for both).
    DATABASE_STATEMENT_TIMEOUT_SECONDS: {
      type: "integer",
      default: 30,
      minimum: 0,
      maximum: 86400,
    },
    DATABASE_WORKER_STATEMENT_TIMEOUT_SECONDS: {
      type: "integer",
      default: 0,
      minimum: 0,
      maximum: 86400,
    },
    DATABASE_LOCK_TIMEOUT_SECONDS: { type: "integer", default: 10, minimum: 0, maximum: 86400 },
    DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_SECONDS: {
      type: "integer",
      default: 60,
      minimum: 0,
      maximum: 86400,
    },

    // Redis / queue
    REDIS_URL: { type: "string", default: "redis://localhost:6379" },

    // App-wide rate-limit ceiling, in requests per minute per client (M30 T30.5).
    // Real deployment config, not a debug switch: a benchmark raises it
    // explicitly, and whatever a deployment runs with is visible in its config
    // rather than hidden behind a mode flag.
    RATE_LIMIT_MAX: { type: "number", default: 100 },

    // How many API instances this deployment runs (M47 D47.2). Read ONLY when
    // the shared limiter store is unreachable: each instance then limits from
    // its own in-memory counter at `limit / EXPECTED_INSTANCES`, which is
    // inaccurate and bounded rather than open or closed. Default 1, which is
    // correct for a single-instance deployment and conservative for any other.
    EXPECTED_INSTANCES: { type: "number", default: 1 },

    // How long the process gives itself to close after SIGTERM, in seconds
    // (M81 T81.4): live connections are told to come back, requests in flight
    // finish, and whatever is still open after this is left behind. Read by the
    // API and by the worker. Keep it below the platform's own wait before it
    // kills (Docker and Swarm: 10 s unless `stop_grace_period` says more), or
    // the platform decides instead.
    SHUTDOWN_GRACE_SECONDS: { type: "number", default: 10, minimum: 1, maximum: 600 },

    // Google OAuth — required now that phase 4 (Google login) depends on it;
    // no default on purpose, an empty string would silently defeat the
    // `required` check below.
    GOOGLE_CLIENT_ID: { type: "string" },

    // Transactional email (phase 1: raw SMTP)
    SMTP_HOST: { type: "string", default: "" },
    SMTP_PORT: { type: "number", default: 587 },
    SMTP_USER: { type: "string", default: "" },
    SMTP_PASS: { type: "string", default: "" },
    EMAIL_FROM: { type: "string", default: "no-reply@example.com" },

    // Object storage (S3-compatible, e.g. Contabo). Left with empty defaults so
    // dev/test can boot without a bucket; a production boot asserts they're all
    // set (see assertMediaStorageConfigured in src/lib/storage/s3-storage.ts).
    S3_ENDPOINT: { type: "string", default: "" },
    S3_REGION: { type: "string", default: "" },
    S3_BUCKET: { type: "string", default: "" },
    S3_ACCESS_KEY_ID: { type: "string", default: "" },
    S3_SECRET_ACCESS_KEY: { type: "string", default: "" },
    // Path-style addressing is required by Contabo; keep it on by default.
    S3_FORCE_PATH_STYLE: { type: "boolean", default: true },
    S3_PUBLIC_BASE_URL: { type: "string", default: "" },
    // #158: whether anybody holding an object URL of the environment's bucket can
    // read it. Declared, never inferred; undeclared is private, as before.
    S3_PUBLIC: { type: "boolean", default: false },
    // The upload host, when the provider's is not its endpoint. Contabo
    // addresses buckets `<account>:<bucket>` and refuses a presigned POST built
    // against `<endpoint>/<bucket>` — see `uploadUrlFor` in s3-storage.ts.
    S3_UPLOAD_URL: { type: "string", default: "" },

    // Which upload shape this deployment runs (M60 T60.7): `direct` posts
    // straight to the bucket, `in_process` posts to this server, which enforces
    // the same signed conditions itself and writes to disk. It is here rather
    // than in `Setting` because it is a fact about the MACHINE — whether a
    // bucket exists and is reachable from a visitor's browser — and an operator
    // toggling it in a dashboard would be claiming infrastructure into
    // existence. See `src/lib/storage/storage-mode.ts`.
    MEDIA_STORAGE_MODE: { type: "string", default: "direct" },
    // Read only when the mode is `in_process`. Required at boot in production —
    // deliberately not defaulted, because a default under the working directory
    // puts a production library somewhere a redeploy removes.
    MEDIA_LOCAL_ROOT: { type: "string", default: "" },
    MEDIA_LOCAL_PUBLIC_BASE_URL: { type: "string", default: "" },

    // Stripe (M6). Empty defaults so dev/test boot without payment configured;
    // the Stripe client fails fast at first use if the secret is unset. Card
    // data never touches our server — we hold only a PaymentIntent id + status.
    STRIPE_SECRET_KEY: { type: "string", default: "" },
    STRIPE_PUBLISHABLE_KEY: { type: "string", default: "" },
    STRIPE_WEBHOOK_SECRET: { type: "string", default: "" },
  },
} as const;

/**
 * TypeScript type matching the schema above, used for type-safe access to
 * fastify.config across the app.
 */
export interface EnvConfig {
  NODE_ENV: "development" | "test" | "production";
  PORT: number;
  LOG_LEVEL: string;
  TRUST_PROXY: string;
  DOCS_ENABLED: boolean;
  EXPOSE_VERSION: boolean;
  METRICS_TOKEN?: string;
  QUARKINO_MODULES?: string;
  QUARKINO_LOCALES_DIR?: string;

  JWT_SECRET: string;
  COOKIE_SECRET: string;
  ACCESS_TOKEN_TTL: string;
  REFRESH_TOKEN_TTL: string;
  COOKIE_DOMAIN: string;
  COOKIE_SAMESITE: "lax" | "strict" | "none";
  OTP_PEPPER: string;
  ENCRYPTION_KEY: string;
  SMS_TEST_NUMBERS?: string;

  CORS_ORIGIN: string;

  PUBLIC_APP_URL: string;
  ADMIN_APP_URL?: string;
  PUBLIC_WEB_URL: string;
  EMAIL_REPLY_TO: string;

  DATABASE_URL: string;
  DATABASE_STATEMENT_TIMEOUT_SECONDS: number;
  DATABASE_WORKER_STATEMENT_TIMEOUT_SECONDS: number;
  DATABASE_LOCK_TIMEOUT_SECONDS: number;
  DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_SECONDS: number;

  REDIS_URL: string;
  RATE_LIMIT_MAX: number;
  EXPECTED_INSTANCES: number;
  SHUTDOWN_GRACE_SECONDS: number;

  GOOGLE_CLIENT_ID: string;

  SMTP_HOST: string;
  SMTP_PORT: number;
  SMTP_USER: string;
  SMTP_PASS: string;
  EMAIL_FROM: string;

  S3_ENDPOINT: string;
  S3_REGION: string;
  S3_BUCKET: string;
  S3_ACCESS_KEY_ID: string;
  S3_SECRET_ACCESS_KEY: string;
  S3_FORCE_PATH_STYLE: boolean;
  S3_PUBLIC_BASE_URL: string;
  S3_PUBLIC: boolean;
  S3_UPLOAD_URL: string;

  MEDIA_STORAGE_MODE: string;
  MEDIA_LOCAL_ROOT: string;
  MEDIA_LOCAL_PUBLIC_BASE_URL: string;

  STRIPE_SECRET_KEY: string;
  STRIPE_PUBLISHABLE_KEY: string;
  STRIPE_WEBHOOK_SECRET: string;
}
