import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  DATABASE_PASSWORD_KEY,
  DATABASE_PASSWORD_REFUSAL,
  ENCRYPTION_KEY_REFUSAL,
  ENV_SECRET_KEYS,
  ROTATABLE_ENV_SECRETS,
  ROTATION_CONSEQUENCES,
  generateDatabasePassword,
  generateEnvSecret,
  isRotatable,
  nextEnvSecrets,
  withEnvValue,
  type EnvSecretKey,
} from "../lib/secrets/env-provision.js";
import { parse, UsageError, type Command } from "./command.js";
import { EXIT } from "./reporter.js";

/**
 * `quarkino secrets:bootstrap [--rotate <KEY>] [--force-encryption-key]
 * [--postgres-password]` (M69 T69.5's provisioning, M74 T74.6): the
 * environment secrets an instance generates for itself, written into its
 * `.env` (`BOOTSTRAP_ENV_FILE` names another), mode 0600. A value this finds
 * set is kept; one it generates is written and never printed: the output names
 * keys, not values. `--postgres-password` adds the compose bundle's database
 * password (T74.9), which the app itself never reads.
 */

function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m) out[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
  return out;
}

function writeSecrets(path: string, text: string): void {
  writeFileSync(path, text, { mode: 0o600 });
  chmodSync(path, 0o600);
}

export const secretsCommand: Command = (args, context) => {
  const { values, positionals } = parse(args, {
    rotate: { type: "string" },
    "force-encryption-key": { type: "boolean", default: false },
    "postgres-password": { type: "boolean", default: false },
  });
  if (positionals.length > 0) throw new UsageError(`unexpected ${positionals.join(" ")}`);
  const { reporter, env } = context;
  const path = resolve(context.cwd, env.BOOTSTRAP_ENV_FILE ?? ".env");
  const existingText = existsSync(path) ? readFileSync(path, "utf8") : "";

  if (values.rotate !== undefined) {
    const key = values.rotate;
    if (key === "ENCRYPTION_KEY") {
      reporter.error(ENCRYPTION_KEY_REFUSAL);
      return { exitCode: EXIT.failed };
    }
    if (key === DATABASE_PASSWORD_KEY) {
      reporter.error(DATABASE_PASSWORD_REFUSAL);
      return { exitCode: EXIT.failed };
    }
    if (!isRotatable(key)) {
      throw new UsageError(
        `--rotate takes one of ${ROTATABLE_ENV_SECRETS.join(", ")}; "${key}" is not one`,
      );
    }
    if (!(key in parseEnv(existingText))) {
      // The live value is somewhere this cannot see (the host, a secret store).
      // Writing a second one here would change nothing that runs.
      reporter.error(`${key} is not in ${path}; rotate it where it is set.`);
      return { exitCode: EXIT.failed };
    }
    writeSecrets(path, withEnvValue(existingText, key, generateEnvSecret(key)));
    reporter.say(`Rotated ${key} → ${path}. Restart the API and the worker.`);
    reporter.say("What this ends:");
    for (const line of ROTATION_CONSEQUENCES[key]) reporter.say(`  - ${line}`);
    if (env[key]) {
      reporter.warn(
        `Note: ${key} is also set in this environment, which wins over ${path} for anything ` +
          "started from it.",
      );
    }
    return { exitCode: EXIT.ok, result: { path, rotated: key } };
  }

  const existing = parseEnv(existingText);
  const merged: Partial<Record<EnvSecretKey, string>> = {};
  for (const key of ENV_SECRET_KEYS) merged[key] = env[key] ?? existing[key];
  let next;
  try {
    next = nextEnvSecrets(merged, { forceEncryptionKey: values["force-encryption-key"] });
  } catch (error) {
    reporter.error((error as Error).message);
    return { exitCode: EXIT.failed };
  }
  const { values: secrets } = next;
  const fresh: Record<string, string> = {};
  for (const key of next.generated) fresh[key] = secrets[key];
  if (
    values["postgres-password"] &&
    !(env[DATABASE_PASSWORD_KEY] ?? existing[DATABASE_PASSWORD_KEY] ?? "").trim()
  ) {
    fresh[DATABASE_PASSWORD_KEY] = generateDatabasePassword();
  }
  const generated = Object.keys(fresh);
  if (generated.length === 0) {
    reporter.say("All env secrets already present: nothing to do.");
    return { exitCode: EXIT.ok, result: { path, generated } };
  }
  let text = existingText;
  for (const [key, value] of Object.entries(fresh)) text = withEnvValue(text, key, value);
  writeSecrets(path, text);
  reporter.say(`Provisioned: ${generated.join(", ")} → ${path}`);
  return { exitCode: EXIT.ok, result: { path, generated } };
};
