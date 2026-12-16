import { resolve } from "node:path";
import envSchemaValidate from "env-schema";
import { envSchema } from "../../config/env.schema.js";
import { buildReferenceRegistry } from "../../data/reference/registry.js";
import { MIGRATIONS_DIR, shippedMigrations, type SchemaState } from "../../data/schema-state.js";
import { LOCALES_DIR_VARIABLE } from "../../i18n/locales-directory.js";
import { ENV_SECRET_KEYS, envSecretsProblem } from "../../lib/secrets/env-provision.js";
import { assertBrowserOriginsNamed } from "../../config/browser-origins.js";
import { assertMediaStorageConfigured } from "../../lib/storage/s3-storage.js";
import { composeUnits } from "../../modules/composition.js";
import { unitsWithLocalesDirectory } from "../../modules/locales-unit.js";
import {
  MODULES_VARIABLE,
  moduleSelectionFor,
  resolveModuleSelection,
  type ModuleChoice,
  type ModuleSelection,
} from "../../modules/selection.js";
import { buildVersion, parseRelease } from "../../version.js";
import { checkBackupFile } from "./backup.js";
import { judgeUpgrade, readReleasePolicy, RELEASE_POLICY_FILE } from "./policy.js";
import { PROBES, type DatabaseFacts, type PreflightProbes } from "./probes.js";

/**
 * Preflight (M74 T74.7): what an install or an upgrade must find before it
 * writes anything, read-only, each check naming what it found and, when it
 * refuses, the fix. A check that needs another's answer is skipped when that
 * one failed, and says which. The first step of `install`, and of `upgrade`
 * (T74.8); `quarkino preflight install|upgrade` runs it alone.
 */

export type PreflightKind = "install" | "upgrade";

export interface CheckResult {
  check: string;
  status: "ok" | "refused" | "skipped";
  message: string;
  /** What to do about a refusal. */
  fix?: string;
}

export interface PreflightPlan {
  /** The migrations the command will apply, in order. */
  migrations: string[];
  /** The reference-data definitions it will sync, in order. */
  referenceData: string[];
}

export interface PreflightReport {
  kind: PreflightKind;
  ok: boolean;
  checks: CheckResult[];
  /** What the command will do; only when every check passed. */
  plan: PreflightPlan | null;
}

export interface PreflightInput {
  env: NodeJS.ProcessEnv;
  cwd: string;
  modules?: ModuleChoice | ModuleSelection;
  backupConfirmed?: boolean;
  backupFile?: string;
}

/** What it reads besides the environment. Tests replace a part. */
export interface PreflightDeps {
  probes: PreflightProbes;
  /** This build's migrations. */
  migrations: string;
  /** This build's `release-policy.json`. */
  policyFile: string;
}

export const PREFLIGHT_DEPS: PreflightDeps = {
  probes: PROBES,
  migrations: MIGRATIONS_DIR,
  policyFile: RELEASE_POLICY_FILE,
};

export const MIN_POSTGRES = 170000;
export const MIN_REDIS_MAJOR = 7;

/**
 * What the schema refuses, by variable: `env-schema`'s errors, never a value.
 * A secret that is unset or empty is the secrets check's to report, once.
 */
export function envProblems(env: NodeJS.ProcessEnv): string[] {
  try {
    envSchemaValidate({ schema: envSchema, data: { ...env }, env: false, dotenv: false });
    return [];
  } catch (error) {
    const errors = (error as { errors?: EnvError[] }).errors;
    if (!errors) return [(error as Error).message];
    const secretUnset = (key: string) =>
      (ENV_SECRET_KEYS as readonly string[]).includes(key) && !env[key];
    return errors
      .map((entry) => ({
        key: entry.params.missingProperty ?? entry.instancePath.replace(/^\//, ""),
        entry,
      }))
      .filter(({ key }) => !secretUnset(key))
      .map(({ key, entry }) =>
        entry.params.missingProperty
          ? `${key} is not set`
          : `${key} ${entry.message ?? "is not valid"}`,
      );
  }
}

interface EnvError {
  instancePath: string;
  message?: string;
  params: { missingProperty?: string };
}

/** A server's address, for a message: never the password its URL holds. */
export function where(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname}:${parsed.port || "(default port)"}${parsed.pathname === "/" ? "" : parsed.pathname}`;
  } catch {
    return "(a URL that does not parse)";
  }
}

/** An error's words, with the URL's password taken out wherever it appears. */
export function reason(error: unknown, url: string): string {
  // A system error's message carries its code; Node's connect gives an empty one
  // (an AggregateError over each address it tried), and then the code is all.
  const { message, code } = error as { message?: string; code?: string };
  const text = message || code || String(error);
  let secret = "";
  try {
    secret = decodeURIComponent(new URL(url).password);
  } catch {
    // Nothing to take out of a URL that does not parse.
  }
  return secret ? text.split(secret).join("***") : text;
}

/** What the API refuses to boot with in production, beyond the schema. */
export function productionProblems(env: NodeJS.ProcessEnv): string[] {
  if (env.NODE_ENV !== "production") return [];
  const problems: string[] = [];
  for (const assert of [assertMediaStorageConfigured, assertBrowserOriginsNamed]) {
    try {
      assert(env);
    } catch (error) {
      problems.push((error as Error).message);
    }
  }
  return problems;
}

export const postgresVersion = (num: number) => `${Math.floor(num / 10000)}.${num % 10000}`;

export async function runPreflight(
  kind: PreflightKind,
  input: PreflightInput,
  deps: PreflightDeps = PREFLIGHT_DEPS,
): Promise<PreflightReport> {
  const { env } = input;
  const checks: CheckResult[] = [];
  const ok = (check: string, message: string) => checks.push({ check, status: "ok", message });
  const refuse = (check: string, message: string, fix: string) =>
    checks.push({ check, status: "refused", message, fix });
  const skip = (check: string, message: string) =>
    checks.push({ check, status: "skipped", message });

  // 1. The environment, as the API validates it; and in production, the storage it demands.
  const problems = envProblems(env);
  problems.push(...productionProblems(env));
  if (problems.length === 0) ok("environment", "valid against src/config/env.schema.ts");
  else {
    refuse(
      "environment",
      problems.join("; "),
      "set each one in the environment; `.env.example` describes every variable",
    );
  }

  // 2. The secrets an instance generates for itself.
  const secrets = envSecretsProblem(env);
  if (secrets === null) ok("secrets", `${ENV_SECRET_KEYS.join(", ")} are set`);
  else refuse("secrets", secrets.message, secrets.fix);

  // 3. The modules.
  let selection: ModuleSelection | null = null;
  try {
    selection =
      input.modules !== undefined
        ? moduleSelectionFor(input.modules)
        : resolveModuleSelection(env[MODULES_VARIABLE]);
    ok("modules", selection.units.map((unit) => unit.id).join(", "));
  } catch (error) {
    refuse(
      "modules",
      (error as Error).message,
      `set ${MODULES_VARIABLE} to module ids, or unset it`,
    );
  }

  // 4. Postgres and Redis: there, and new enough.
  let facts: DatabaseFacts | null = null;
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) skip("postgres", "DATABASE_URL is not set (see environment)");
  else {
    try {
      facts = await deps.probes.database(databaseUrl, deps.migrations);
      if (facts.serverVersionNum < MIN_POSTGRES) {
        refuse(
          "postgres",
          `${where(databaseUrl)} runs Postgres ${postgresVersion(facts.serverVersionNum)}; the minimum is 17`,
          "upgrade the server to Postgres 17 or newer",
        );
        facts = null;
      } else {
        ok(
          "postgres",
          `${where(databaseUrl)}, Postgres ${postgresVersion(facts.serverVersionNum)}`,
        );
      }
    } catch (error) {
      refuse(
        "postgres",
        `${where(databaseUrl)} did not answer: ${reason(error, databaseUrl)}`,
        "check DATABASE_URL, and that the server is running and reachable from here",
      );
    }
  }
  const redisUrl = env.REDIS_URL;
  if (!redisUrl) {
    refuse("redis", "REDIS_URL is not set, and the worker requires it", "set REDIS_URL");
  } else {
    try {
      const version = await deps.probes.redisVersion(redisUrl);
      const major = Number(/^(\d+)/.exec(version)?.[1] ?? 0);
      if (major < MIN_REDIS_MAJOR) {
        refuse(
          "redis",
          `${where(redisUrl)} runs Redis ${version}; the minimum is 7`,
          "upgrade the server to Redis 7 or newer",
        );
      } else {
        ok("redis", `${where(redisUrl)}, Redis ${version}`);
      }
    } catch (error) {
      refuse(
        "redis",
        `${where(redisUrl)} did not answer: ${reason(error, redisUrl)}`,
        "check REDIS_URL, and that the server is running and reachable from here",
      );
    }
  }

  // 5. The database: one to install into, or an instance to upgrade, by a path the policy allows.
  const state: SchemaState | null = facts?.state ?? null;
  if (!facts)
    skip(kind === "install" ? "database" : "upgrade path", "needs Postgres (see postgres)");
  else if (kind === "install") {
    if (facts.install) {
      ok(
        "database",
        `already installed on ${facts.install.bootstrappedAt.toISOString()} (version ` +
          `${facts.install.version}): install changes nothing it holds`,
      );
    } else if (facts.tables === 0) {
      ok("database", "empty: install creates the schema");
    } else if (!state) {
      refuse(
        "database",
        `it holds ${facts.tables} table${facts.tables === 1 ? "" : "s"} and no migration ` +
          "history: it is not a Quarkino instance",
        "install into an empty database, or point DATABASE_URL at this instance's",
      );
    } else if (facts.appliedOurs === 0 && state.unknown.length > 0) {
      refuse(
        "database",
        "its migration history is another application's: none of it is this build's",
        "install into an empty database",
      );
    } else {
      ok("database", "migrated, and not installed yet: install continues from there");
    }
  } else if (!state) {
    refuse(
      "upgrade path",
      facts.tables === 0
        ? "the database is empty: there is no instance to upgrade"
        : "the database has no migration history: it is not a Quarkino instance",
      "install it instead: `quarkino install`",
    );
  } else {
    let policy;
    try {
      policy = readReleasePolicy(deps.policyFile);
    } catch (error) {
      refuse(
        "upgrade path",
        (error as Error).message,
        "deploy a build whose release-policy.json is intact",
      );
    }
    if (policy) {
      // The newest completed upgrade to a release, else the install's (D-005 §7).
      const release = facts.upgrades.find((upgrade) => parseRelease(upgrade.toVersion));
      const verdict = judgeUpgrade({
        installed: release?.toVersion ?? facts.install?.version ?? null,
        target: buildVersion(env),
        policy,
        unknown: state.unknown,
      });
      if (verdict.allowed) ok("upgrade path", verdict.message);
      else refuse("upgrade path", verdict.message, verdict.fix);
    }
  }

  // 6. The migrations.
  let pending: string[] = [];
  if (!facts) skip("migrations", "needs Postgres (see postgres)");
  else if (!state) {
    if (kind === "install") {
      const all = shippedMigrations(deps.migrations);
      pending = all;
      ok("migrations", `none applied: install applies all ${all.length}`);
    } else skip("migrations", "no migration history (see upgrade path)");
  } else {
    const refused: string[] = [];
    if (state.failed.length > 0) {
      refuse(
        "migrations",
        `${state.failed.join(", ")} started and never finished`,
        "repair what it left, then mark it with `prisma migrate resolve` (docs/migrations.md)",
      );
      refused.push("failed");
    }
    if (state.unknown.length > 0) {
      refuse(
        "migrations",
        `the database has applied ${state.unknown.join(", ")}, which this build does not have: it is newer than this build`,
        "deploy the release that applied them; a downgrade is refused. To run this build on it, " +
          "start its API and worker without upgrading: rollback mode (D-005 §6)",
      );
      refused.push("unknown");
    }
    if (refused.length === 0) {
      pending = state.pending;
      ok(
        "migrations",
        pending.length === 0 ? "up to date" : `${pending.length} to apply: ${pending.join(", ")}`,
      );
    }
  }

  // 7. The operator's languages.
  const localesDir = env[LOCALES_DIR_VARIABLE];
  if (!localesDir) skip("locales", `${LOCALES_DIR_VARIABLE} is not set`);
  else if (!selection) skip("locales", "needs the modules (see modules)");
  else {
    try {
      const units = unitsWithLocalesDirectory(selection, localesDir);
      composeUnits(units);
      const directory = units.at(-1)!;
      ok(
        "locales",
        `${localesDir} loads: ${(directory.contributes.locales ?? []).map((locale) => locale.code).join(", ")}`,
      );
    } catch (error) {
      refuse(
        "locales",
        (error as Error).message,
        `fix the directory, or unset ${LOCALES_DIR_VARIABLE}`,
      );
    }
  }

  // 8. An upgrade that migrates: a backup first.
  if (kind === "upgrade") {
    if (!facts || !state) skip("backup", "needs the migrations (see migrations)");
    else if (pending.length === 0) skip("backup", "no migration is pending, so none is asked for");
    else if (input.backupConfirmed) ok("backup", "confirmed with --backup-confirmed");
    else if (input.backupFile) {
      const lastUpgrade = facts.upgrades[0];
      const notBefore = lastUpgrade
        ? { at: lastUpgrade.finishedAt, what: "last upgrade" }
        : facts.install
          ? { at: facts.install.bootstrappedAt, what: "install" }
          : null;
      const verdict = await checkBackupFile(resolve(input.cwd, input.backupFile), notBefore);
      if (verdict.ok) ok("backup", verdict.message);
      else
        refuse(
          "backup",
          verdict.message,
          "take a new one (`pg_dump -Fc`, or the bundle's backup service) and name it",
        );
    } else {
      refuse(
        "backup",
        `${pending.length} migration${pending.length === 1 ? " is" : "s are"} pending, and no backup is acknowledged`,
        "take one (`pg_dump -Fc`, or the bundle's backup service) and pass --backup-file <path>, or pass --backup-confirmed",
      );
    }
  }

  const passed = checks.every((check) => check.status !== "refused");
  return {
    kind,
    ok: passed,
    checks,
    plan:
      passed && selection
        ? {
            migrations: pending,
            referenceData: buildReferenceRegistry(selection.units).definitions.map(
              (definition) => definition.key,
            ),
          }
        : null,
  };
}
