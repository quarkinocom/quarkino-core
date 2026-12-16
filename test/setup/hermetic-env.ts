/**
 * The variables `src/config/env.schema.ts` requires and gives no default, in
 * one place (BUG-CI-01).
 *
 * The suite is hermetic — `vitest.config.ts` supplies every secret it needs, so
 * a test never depends on a developer's `.env`. That was written as a property
 * of "the test job", but it is only a property of *Vitest*: the two artifact
 * generators (`scripts/gen-endpoint-inventory.ts`, `scripts/gen-bundles.ts`)
 * boot the same app under `tsx`, see none of `vitest.config.ts`, and therefore
 * failed in CI — where there is no `.env` — the moment the suite went green.
 *
 * These are placeholders, not secrets: nothing signs, encrypts or authenticates
 * with them. They exist so the app's env schema is satisfied while its route
 * table is read.
 */
export const placeholderSecrets = {
  JWT_SECRET: "test-jwt-secret-0000000000000000000000000000",
  COOKIE_SECRET: "test-cookie-secret-000000000000000000000000",
  OTP_PEPPER: "test-otp-pepper-0000000000000000000000000000",
  // A valid 32-byte key, base64-encoded (see src/lib/crypto/secret-box.ts).
  ENCRYPTION_KEY: "cWMtdGVzdC1lbmNyeXB0aW9uLWtleS0zMi1ieXRlcyE=",
  GOOGLE_CLIENT_ID: "test-client-id.apps.googleusercontent.com",
} as const;

/**
 * Fill in only what is missing, and return what was filled.
 *
 * Call it **after** `.env` has been loaded, so a developer's real configuration
 * always wins and this is a no-op locally. In CI nothing is set, so all five
 * are supplied.
 */
export function applyPlaceholderSecrets(env: NodeJS.ProcessEnv = process.env): string[] {
  const filled: string[] = [];
  for (const [key, value] of Object.entries(placeholderSecrets)) {
    if (!env[key]) {
      env[key] = value;
      filled.push(key);
    }
  }
  return filled;
}

/**
 * Variables that decide what an INSTALLATION is, and so must never reach the
 * suite from a developer's `.env` (M70 T70.3 AC6).
 *
 * `vitest.config.ts` loads `.env` (it needs the database URLs), and a forked
 * worker inherits the whole environment. A developer who set
 * `QUARKINO_MODULES=content` to try a content-only instance would then run
 * 1 100 test files against an app with no shop, and every commerce test would
 * fail for a reason nothing in the failure names — or, worse, the guards that
 * read the full surface would pass against a smaller one. In the suite,
 * `buildApp()` means every module; a test that wants fewer passes them.
 */
export const INSTALL_TIME_VARIABLES = ["QUARKINO_MODULES"] as const;

/** Remove the install-time variables, and return the ones that were set. */
export function scrubInstallTimeVariables(env: NodeJS.ProcessEnv = process.env): string[] {
  const removed: string[] = [];
  for (const key of INSTALL_TIME_VARIABLES) {
    if (key in env) {
      delete env[key];
      removed.push(key);
    }
  }
  return removed;
}
