import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { envSchema } from "../../src/config/env.schema.js";
import {
  DATABASE_PASSWORD_REFUSAL,
  ENCRYPTION_KEY_REFUSAL,
  ENV_SECRET_KEYS,
  ROTATABLE_ENV_SECRETS,
  ROTATION_CONSEQUENCES,
  envSecretsProblem,
  nextEnvSecrets,
  withEnvValue,
} from "../../src/lib/secrets/env-provision.js";

describe("env secret provisioning (M23 T23.6, M69 T69.5)", () => {
  it("generates all four secrets at the required strength when the env is blank", () => {
    const { values, generated } = nextEnvSecrets({});
    expect(generated.sort()).toEqual([
      "COOKIE_SECRET",
      "ENCRYPTION_KEY",
      "JWT_SECRET",
      "OTP_PEPPER",
    ]);
    expect(values.JWT_SECRET.length).toBeGreaterThanOrEqual(32);
    expect(values.COOKIE_SECRET.length).toBeGreaterThanOrEqual(32);
    expect(values.OTP_PEPPER.length).toBeGreaterThanOrEqual(32);
    expect(values.ENCRYPTION_KEY.length).toBeGreaterThanOrEqual(43);
    // ENCRYPTION_KEY is base64 of 32 raw bytes
    expect(Buffer.from(values.ENCRYPTION_KEY, "base64")).toHaveLength(32);
    // Every secret differs from every other (key separation)
    expect(new Set(Object.values(values)).size).toBe(4);
  });

  it("keeps existing values untouched (idempotent) and generates nothing", () => {
    const existing = {
      JWT_SECRET: "a".repeat(40),
      COOKIE_SECRET: "b".repeat(40),
      OTP_PEPPER: "d".repeat(40),
      ENCRYPTION_KEY: "c".repeat(44),
    };
    const { values, generated } = nextEnvSecrets(existing);
    expect(generated).toEqual([]);
    expect(values).toEqual(existing);
  });

  it("only fills the missing ones — an install with every key but OTP_PEPPER gains it (AC1)", () => {
    const { values, generated } = nextEnvSecrets({
      JWT_SECRET: "x".repeat(40),
      COOKIE_SECRET: "y".repeat(40),
      ENCRYPTION_KEY: "c".repeat(44),
    });
    expect(generated).toEqual(["OTP_PEPPER"]);
    expect(values.JWT_SECRET).toBe("x".repeat(40));
    expect(values.OTP_PEPPER.length).toBeGreaterThanOrEqual(32);
  });

  it("refuses to rotate an existing ENCRYPTION_KEY", () => {
    expect(() =>
      nextEnvSecrets({ ENCRYPTION_KEY: "c".repeat(44) }, { forceEncryptionKey: true }),
    ).toThrow(/Refusing to rotate ENCRYPTION_KEY/);
  });

  it("provisions exactly the schema's generated secrets — a fifth cannot be added to one alone (AC4)", () => {
    // A generated secret, as the schema states one: a string with a minimum
    // length of at least 32 and no default. Read off the schema, so a secret
    // added there without provisioning here fails.
    const properties = envSchema.properties as Record<
      string,
      { type?: string; minLength?: number; default?: unknown }
    >;
    const generatedBySchema = Object.entries(properties)
      .filter(
        ([, spec]) =>
          spec.type === "string" && (spec.minLength ?? 0) >= 32 && spec.default === undefined,
      )
      .map(([key]) => key)
      .sort();
    expect([...ENV_SECRET_KEYS].sort()).toEqual(generatedBySchema);
    for (const key of ENV_SECRET_KEYS) {
      expect(envSchema.required, `${key} is provisioned but not required`).toContain(key);
    }
  });

  it("states what every rotatable key ends, and ENCRYPTION_KEY is not one of them (AC3)", () => {
    expect([...ROTATABLE_ENV_SECRETS].sort()).toEqual([
      "COOKIE_SECRET",
      "JWT_SECRET",
      "OTP_PEPPER",
    ]);
    for (const key of ROTATABLE_ENV_SECRETS) {
      expect(ROTATION_CONSEQUENCES[key].length, key).toBeGreaterThan(0);
    }
    // The measured truth, pinned: sessions survive a JWT rotation, and since
    // #1277 so do the address blocks.
    const jwt = ROTATION_CONSEQUENCES.JWT_SECRET.join(" ");
    expect(jwt).toContain("Nobody is signed out");
    expect(jwt).toContain("IP blocks and abuse counters are NOT affected");
  });
});

describe("withEnvValue — one assignment, everything else kept", () => {
  it("replaces the assignment in place and keeps comments, order and blank lines", () => {
    const text = "# app\nPORT=4000\n\nJWT_SECRET=old\n# tail\n";
    expect(withEnvValue(text, "JWT_SECRET", "new")).toBe(
      "# app\nPORT=4000\n\nJWT_SECRET=new\n# tail\n",
    );
  });

  it("fills an empty assignment copied from .env.example rather than adding a second", () => {
    expect(withEnvValue("OTP_PEPPER=\nPORT=1\n", "OTP_PEPPER", "v")).toBe("OTP_PEPPER=v\nPORT=1\n");
  });

  it("collapses duplicates onto the first, so which value wins is never the loader's call", () => {
    expect(withEnvValue("A=1\nJWT_SECRET=x\nB=2\nJWT_SECRET=y\n", "JWT_SECRET", "z")).toBe(
      "A=1\nJWT_SECRET=z\nB=2\n",
    );
  });

  it("reads an `export` assignment as one", () => {
    expect(withEnvValue("export JWT_SECRET=x\n", "JWT_SECRET", "z")).toBe("JWT_SECRET=z\n");
  });

  it("appends when absent, adding the missing newline first", () => {
    expect(withEnvValue("PORT=1", "OTP_PEPPER", "v")).toBe("PORT=1\nOTP_PEPPER=v\n");
    expect(withEnvValue("", "OTP_PEPPER", "v")).toBe("OTP_PEPPER=v\n");
  });

  it("does not mistake a key that merely starts the same way", () => {
    expect(withEnvValue("JWT_SECRET_OLD=x\n", "JWT_SECRET", "z")).toBe(
      "JWT_SECRET_OLD=x\nJWT_SECRET=z\n",
    );
  });
});

/**
 * `quarkino secrets:bootstrap` (M74 T74.6; `npm run bootstrap:secrets`), run
 * for real against a temporary `.env` (`BOOTSTRAP_ENV_FILE`), in an
 * environment that holds none of the secrets — the test process's own would
 * otherwise count as "already present". From the checkout, whose own `.env`
 * the command must not read as the environment.
 */
describe("the bootstrap CLI (T69.5)", () => {
  const tsx = resolve("node_modules/.bin/tsx");
  const cli = resolve("src/cli.ts");
  let dir: string;
  let envFile: string;

  const run = (...args: string[]) =>
    spawnSync(tsx, [cli, "secrets:bootstrap", ...args], {
      cwd: resolve("."),
      encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: process.env.HOME, BOOTSTRAP_ENV_FILE: envFile },
    });
  const read = () => readFileSync(envFile, "utf8");
  const valuesIn = (text: string) =>
    Object.fromEntries(
      text
        .split("\n")
        .map((line) => /^([A-Z_]+)=(.*)$/.exec(line))
        .filter((m): m is RegExpExecArray => m !== null)
        .map((m) => [m[1]!, m[2]!]),
    );
  /** AC5: no value the file holds is ever printed. */
  const expectNoValueIn = (output: string, values: Record<string, string>) => {
    for (const [key, value] of Object.entries(values)) {
      if (value.length >= 8) expect(output, `${key}'s value was printed`).not.toContain(value);
    }
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "bootstrap-secrets-"));
    envFile = join(dir, ".env");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("writes OTP_PEPPER where it is missing, names the key and never the value (AC1, AC5)", () => {
    writeFileSync(
      envFile,
      `PORT=4000\nJWT_SECRET=${"a".repeat(64)}\nCOOKIE_SECRET=${"b".repeat(64)}\n` +
        `OTP_PEPPER=\nENCRYPTION_KEY=${"c".repeat(44)}\n`,
    );
    const result = run();
    expect(result.status, result.stderr).toBe(0);
    const values = valuesIn(read());
    expect(values.OTP_PEPPER!.length).toBeGreaterThanOrEqual(32);
    expect(values.JWT_SECRET).toBe("a".repeat(64));
    expect(result.stdout).toContain("Provisioned: OTP_PEPPER");
    expectNoValueIn(result.stdout + result.stderr, values);
    expect(statSync(envFile).mode & 0o777).toBe(0o600);
  }, 30_000);

  it("leaves an existing OTP_PEPPER unchanged on a second run (AC2)", () => {
    writeFileSync(envFile, "");
    expect(run().status).toBe(0);
    const first = read();
    const again = run();
    expect(again.status).toBe(0);
    expect(again.stdout).toContain("nothing to do");
    expect(read()).toBe(first);
    expectNoValueIn(again.stdout + again.stderr, valuesIn(first));
  }, 30_000);

  it("--rotate changes that one key and says what it ends (AC3, AC5)", () => {
    writeFileSync(envFile, "# instance\nPORT=4000\n");
    expect(run().status).toBe(0);
    const before = valuesIn(read());

    const rotated = run("--rotate", "JWT_SECRET");
    expect(rotated.status, rotated.stderr).toBe(0);
    const after = valuesIn(read());
    expect(after.JWT_SECRET).not.toBe(before.JWT_SECRET);
    expect(after.JWT_SECRET!.length).toBeGreaterThanOrEqual(32);
    for (const key of ["PORT", "COOKIE_SECRET", "OTP_PEPPER", "ENCRYPTION_KEY"]) {
      expect(after[key], key).toBe(before[key]);
    }
    expect(read().startsWith("# instance\nPORT=4000\n")).toBe(true);
    for (const line of ROTATION_CONSEQUENCES.JWT_SECRET) expect(rotated.stdout).toContain(line);
    expectNoValueIn(rotated.stdout + rotated.stderr, { ...before, ...after });
  }, 30_000);

  it("--rotate ENCRYPTION_KEY refuses, with today's words, and changes nothing (AC3)", () => {
    writeFileSync(envFile, "");
    expect(run().status).toBe(0);
    const before = read();
    for (const args of [["--rotate", "ENCRYPTION_KEY"], ["--force-encryption-key"]]) {
      const refused = run(...args);
      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain(ENCRYPTION_KEY_REFUSAL);
      expect(read()).toBe(before);
      expectNoValueIn(refused.stdout + refused.stderr, valuesIn(before));
    }
  }, 30_000);

  it("--postgres-password adds the bundle's database password, URL-safe, once (M74 T74.9 AC6)", () => {
    writeFileSync(envFile, "POSTGRES_PASSWORD=\n");
    // Without the flag it is not the command's: the app never reads it.
    expect(run().status).toBe(0);
    expect(valuesIn(read()).POSTGRES_PASSWORD).toBe("");

    const bundle = run("--postgres-password");
    expect(bundle.status, bundle.stderr).toBe(0);
    const values = valuesIn(read());
    // The bundle writes it into DATABASE_URL as it is.
    expect(values.POSTGRES_PASSWORD).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(bundle.stdout).toContain("Provisioned: POSTGRES_PASSWORD");
    expectNoValueIn(bundle.stdout + bundle.stderr, values);
    expect(statSync(envFile).mode & 0o777).toBe(0o600);

    const again = run("--postgres-password");
    expect(again.stdout).toContain("nothing to do");
    expect(valuesIn(read()).POSTGRES_PASSWORD).toBe(values.POSTGRES_PASSWORD);
  }, 30_000);

  it("--rotate POSTGRES_PASSWORD refuses, saying why, and changes nothing", () => {
    writeFileSync(envFile, "");
    expect(run("--postgres-password").status).toBe(0);
    const before = read();
    const refused = run("--rotate", "POSTGRES_PASSWORD");
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain(DATABASE_PASSWORD_REFUSAL);
    expect(read()).toBe(before);
    expectNoValueIn(refused.stdout + refused.stderr, valuesIn(before));
  }, 30_000);

  it("--rotate refuses a key it does not rotate, and one the file does not hold", () => {
    writeFileSync(envFile, "PORT=4000\n");
    // Not a key it rotates is not a command line it reads: the usage, exit 3.
    const unknown = run("--rotate", "DATABASE_URL");
    expect(unknown.status).toBe(3);
    expect(unknown.stderr).toContain("--rotate takes one of");
    const absent = run("--rotate", "OTP_PEPPER");
    expect(absent.status).toBe(1);
    expect(absent.stderr).toContain("rotate it where it is set");
    expect(read()).toBe("PORT=4000\n");
  }, 30_000);
});

describe("envSecretsProblem: each secret is its own (#1352)", () => {
  const own = Object.fromEntries(ENV_SECRET_KEYS.map((key, i) => [key, `${i}`.repeat(48)]));

  it("finds nothing wrong with four values that differ", () => {
    expect(envSecretsProblem(own)).toBeNull();
  });

  it("names the keys that are not set, and how to generate them", () => {
    const { JWT_SECRET: _gone, ...rest } = own;
    expect(envSecretsProblem({ ...rest, OTP_PEPPER: "" })).toEqual({
      message: "JWT_SECRET, OTP_PEPPER are not set",
      fix: expect.stringContaining("quarkino secrets:bootstrap"),
    });
  });

  it("names the keys that share a value, group by group, and never the value", () => {
    const pasted = "p".repeat(48);
    const problem = envSecretsProblem({ ...own, JWT_SECRET: pasted, COOKIE_SECRET: pasted })!;
    expect(problem.message).toBe(
      "JWT_SECRET and COOKIE_SECRET hold the same value; each secret must be its own",
    );
    expect(problem.fix).toContain("rotate-secrets.md");
    expect(`${problem.message}${problem.fix}`).not.toContain(pasted);

    const all = Object.fromEntries(ENV_SECRET_KEYS.map((key) => [key, pasted]));
    expect(envSecretsProblem(all)!.message).toContain(ENV_SECRET_KEYS.join(" and "));
  });
});
