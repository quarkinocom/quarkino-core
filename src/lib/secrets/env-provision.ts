import { randomBytes } from "node:crypto";

/**
 * Pure provisioning logic for the four **env** secrets a white-label instance
 * bootstraps on first deploy (M23 T23.6; `OTP_PEPPER` since M69 T69.5). Kept
 * side-effect-free so it's unit testable; the CLI command
 * (`quarkino secrets:bootstrap`, `src/cli/secrets.ts`) does the file I/O.
 *
 * Strengths match `src/config/env.schema.ts`: JWT/COOKIE/OTP ≥32 chars,
 * ENCRYPTION_KEY base64 of 32 raw bytes (≥43 chars). Generation is
 * **generate-if-absent** and idempotent — an existing value is kept untouched.
 * Rotating `ENCRYPTION_KEY` is REFUSED: a new key can't decrypt data sealed with
 * the old one, so it would silently orphan every stored secret.
 *
 * Before T69.5 the list was three long, so a fresh install that ran the
 * bootstrap still could not boot: the schema requires `OTP_PEPPER` and nothing
 * generated it. A test now derives the list from the schema, so a fifth secret
 * cannot be added to one and not the other.
 */

export const ENV_SECRET_KEYS = [
  "JWT_SECRET",
  "COOKIE_SECRET",
  "OTP_PEPPER",
  "ENCRYPTION_KEY",
] as const;
export type EnvSecretKey = (typeof ENV_SECRET_KEYS)[number];

/**
 * What is wrong with the instance's secrets, or null: one that is not set, or
 * two that hold the same value (#1352). Each key exists so that losing one
 * does not lose the others, and a value pasted into two of them undoes that
 * while passing every length check. Names keys, never a value.
 */
export function envSecretsProblem(
  env: Record<string, string | undefined>,
): { message: string; fix: string } | null {
  const missing = ENV_SECRET_KEYS.filter((key) => !env[key]);
  if (missing.length > 0) {
    return {
      message: `${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} not set`,
      fix: "run `quarkino secrets:bootstrap`, which generates each one missing into `.env`",
    };
  }
  const keysOf = new Map<string, string[]>();
  for (const key of ENV_SECRET_KEYS) keysOf.set(env[key]!, [...(keysOf.get(env[key]!) ?? []), key]);
  const shared = [...keysOf.values()].filter((keys) => keys.length > 1);
  if (shared.length === 0) return null;
  return {
    message: `${shared.map((keys) => keys.join(" and ")).join("; ")} hold the same value; each secret must be its own`,
    fix: "give each its own value: docs/runbooks/rotate-secrets.md says what replacing each one ends",
  };
}

/** The secrets `--rotate` will replace. `ENCRYPTION_KEY` is not one of them. */
export const ROTATABLE_ENV_SECRETS = ["JWT_SECRET", "COOKIE_SECRET", "OTP_PEPPER"] as const;
export type RotatableEnvSecret = (typeof ROTATABLE_ENV_SECRETS)[number];

/**
 * What rotating each key ends, as the CLI prints it (T69.5 AC3). Measured
 * against the code, not assumed: the breakdown expected "every session is
 * invalidated" of `JWT_SECRET`, and that is false — refresh tokens are opaque
 * rows hashed with plain SHA-256, so sessions survive and only access tokens
 * die. What the key also ended was the surprise: it keyed the IP-address
 * hashes, so a rotation lifted every address block. #1277 gave addresses a key
 * of their own; the line below says so rather than going quiet about it.
 */
export const ROTATION_CONSEQUENCES: Record<RotatableEnvSecret, readonly string[]> = {
  JWT_SECRET: [
    "Every access token stops verifying. Nobody is signed out: each client's next request " +
      "refreshes, because refresh tokens are opaque database rows this key never signed.",
    "IP blocks and abuse counters are NOT affected: addresses are hashed with an instance key of " +
      "their own since #1277, not with this one.",
    "Outstanding proof-of-work challenges and local-storage upload URLs fail; both live for minutes.",
  ],
  COOKIE_SECRET: [
    "Nothing an instance holds today: no cookie is signed with it (the access token is a JWT, " +
      "the refresh token is opaque). It is kept for a plugin that signs a cookie.",
  ],
  OTP_PEPPER: [
    "Every one-time code already sent stops matching: anyone mid-sign-in, or mid-way through " +
      "changing a phone number, asks for a new code.",
  ],
};

export interface EnvSecretResult {
  /** The full resolved set (existing values kept, new ones generated). */
  values: Record<EnvSecretKey, string>;
  /** Which keys were freshly generated this run. */
  generated: EnvSecretKey[];
}

function has(value: string | undefined): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/** A fresh value at the strength the schema requires of `key`. */
export function generateEnvSecret(key: EnvSecretKey): string {
  return key === "ENCRYPTION_KEY"
    ? randomBytes(32).toString("base64") // 44 chars, ≥43; 32 raw bytes for the secret box
    : randomBytes(48).toString("base64url"); // 64 chars, ≥32
}

/**
 * The compose bundle's database password (M74 T74.9). The app never reads it,
 * so it is not one of `ENV_SECRET_KEYS`, which the schema decides; the bundle
 * asks for it with `--postgres-password`. URL-safe, because the bundle writes
 * it into `DATABASE_URL` as it is.
 */
export const DATABASE_PASSWORD_KEY = "POSTGRES_PASSWORD";

export function generateDatabasePassword(): string {
  return randomBytes(32).toString("base64url"); // 43 chars, [A-Za-z0-9_-]
}

/**
 * Why `--rotate POSTGRES_PASSWORD` is refused: the Postgres image reads the
 * variable once, when it initialises an empty data directory, and ignores it
 * after. A new value in `.env` alone would lock the application out.
 */
export const DATABASE_PASSWORD_REFUSAL =
  "Refusing to rotate POSTGRES_PASSWORD here: Postgres read it once, when it initialised its " +
  "data directory. Change it in the database first (ALTER ROLE … PASSWORD), then in .env.";

export const ENCRYPTION_KEY_REFUSAL =
  "Refusing to rotate ENCRYPTION_KEY — a new key cannot decrypt existing data and would orphan every stored secret.";

export function isRotatable(key: string): key is RotatableEnvSecret {
  return (ROTATABLE_ENV_SECRETS as readonly string[]).includes(key);
}

/**
 * Resolve the env secrets: keep any that already exist, generate the rest.
 * `forceEncryptionKey` is the ONLY way to regenerate `ENCRYPTION_KEY`, and it
 * throws — the flag exists solely so an explicit rotation attempt fails loudly
 * rather than corrupting data.
 */
export function nextEnvSecrets(
  existing: Partial<Record<EnvSecretKey, string | undefined>>,
  opts: { forceEncryptionKey?: boolean } = {},
): EnvSecretResult {
  if (has(existing.ENCRYPTION_KEY) && opts.forceEncryptionKey) {
    throw new Error(ENCRYPTION_KEY_REFUSAL);
  }
  const generated: EnvSecretKey[] = [];
  const values = {} as Record<EnvSecretKey, string>;
  for (const key of ENV_SECRET_KEYS) {
    if (has(existing[key])) {
      values[key] = existing[key]!;
    } else {
      values[key] = generateEnvSecret(key);
      generated.push(key);
    }
  }
  return { values, generated };
}

/**
 * `.env` text with `key` set to `value`: the first line that assigns it is
 * replaced in place and any later one removed (a duplicate would leave which
 * value wins to the loader), or the assignment is appended when there is none.
 * Every other line — comments, order, blank lines — is kept byte for byte.
 */
export function withEnvValue(text: string, key: string, value: string): string {
  const assigns = new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=`);
  const lines = text.split("\n");
  let written = false;
  const out: string[] = [];
  for (const line of lines) {
    if (!assigns.test(line)) {
      out.push(line);
    } else if (!written) {
      out.push(`${key}=${value}`);
      written = true;
    }
  }
  if (written) return out.join("\n");
  const sep = text.length > 0 && !text.endsWith("\n") ? "\n" : "";
  return `${text}${sep}${key}=${value}\n`;
}
