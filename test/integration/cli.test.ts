import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import { Ajv2020 } from "ajv/dist/2020.js";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../src/generated/prisma/client.js";
import { cli } from "../helpers/cli.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import { fingerprint } from "../helpers/table-fingerprint.js";
import { useLocalMedia } from "../helpers/local-media.js";

// The recipes here name placeholder images, which are stored when they are (#192).
useLocalMedia();

vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

/**
 * `quarkino` against a database (M74 T74.6): the process an operator runs,
 * spawned against an empty database of its own, and the in-process command
 * where a case needs a fresh instance more than a fresh process.
 */

const REPO = join(import.meta.dirname, "../..");
const TSX = join(REPO, "node_modules/.bin/tsx");
const CLI = join(REPO, "src/cli.ts");
const validate = new Ajv2020({ strict: true }).compile(
  JSON.parse(readFileSync(join(REPO, "src/cli/output.schema.json"), "utf8")) as object,
);

/** This worker's database, suffixed: an empty one nothing else uses. */
const workerUrl = new URL(process.env.DATABASE_URL!);
const emptyName = `${workerUrl.pathname.slice(1)}_cli`;
const emptyUrl = new URL(workerUrl);
emptyUrl.pathname = `/${emptyName}`;
const adminUrl = new URL(workerUrl);
adminUrl.pathname = "/postgres";

async function admin(sql: string): Promise<void> {
  const client = new Client({ connectionString: adminUrl.toString() });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

/**
 * AC6's fakes: every secret the process is given, distinct and greppable. The
 * encryption key is 32 bytes, base64, as the secret box requires; the
 * database password is one the server has never heard of.
 */
const FAKE = {
  JWT_SECRET: "fake-jwt-secret-2f8c61d0a9b34e57b1c6d8e0f2a4b6c8d0e2f4a6b8c0d2e4",
  COOKIE_SECRET: "fake-cookie-secret-7d3e9a1b5c2f4e6a8b0c2d4e6f8a0b2c4d6e8f0a2b4c",
  OTP_PEPPER: "fake-otp-pepper-5a7c9e1b3d5f7a9c1e3b5d7f9a1c3e5b",
  ENCRYPTION_KEY: Buffer.from("fake-encryption-key-cli-test-32b").toString("base64"),
  DEVELOPER_PASSWORD: "fake-developer-passphrase-8e6c4a2b0d9f",
  DATABASE_PASSWORD: "fake-db-password-3c9e7a5b1d",
} as const;

const OWNER = "owner@cli.example.test";
const DEVELOPER = "developer@cli.example.test";

let home: string;
const outputs: { argv: string[]; stdout: string; stderr: string }[] = [];

/**
 * Bootstrap's variables, which this process may hold from a checkout's `.env`:
 * the spawned install reads only the ones a case gives it.
 */
const BOOTSTRAP_VARIABLES = [
  "ADMIN_EMAIL",
  "ADMIN_PASSWORD",
  "DEVELOPER_EMAIL",
  "DEVELOPER_PASSWORD",
  "QUARKINO_SITE_NAME",
  "QUARKINO_DEFAULT_LOCALE",
  "QUARKINO_BASE_CURRENCY",
];

/** `quarkino <argv>`, a process of its own, from a directory with no `.env`. */
function quarkino(argv: string[], env: Record<string, string> = {}) {
  const { DATABASE_PASSWORD: _unused, ...secrets } = FAKE;
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !BOOTSTRAP_VARIABLES.includes(key)),
  );
  const result = spawnSync(TSX, [CLI, ...argv], {
    cwd: home,
    encoding: "utf8",
    env: { ...inherited, ...secrets, DATABASE_URL: emptyUrl.toString(), ...env },
    maxBuffer: 16 * 1024 * 1024,
  });
  outputs.push({ argv, stdout: result.stdout, stderr: result.stderr });
  return result;
}

const passwordsIn = (text: string) =>
  [...text.matchAll(/^password: (\S+)$/gm)].map((match) => match[1]!);

let db: PrismaClient;
let first: ReturnType<typeof quarkino>;

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "quarkino-cli-home-"));
  await admin(`DROP DATABASE IF EXISTS "${emptyName}" WITH (FORCE)`);
  await admin(`CREATE DATABASE "${emptyName}"`);
  db = new PrismaClient({ adapter: new PrismaPg({ connectionString: emptyUrl.toString() }) });
  first = quarkino([
    "install",
    "--owner-email",
    OWNER,
    "--developer-email",
    DEVELOPER,
    "--recipe",
    "corporate-site",
    "--recipe",
    "demo-users",
    "--allow-demo",
  ]);
}, 300_000);

afterAll(async () => {
  await db?.$disconnect();
  await admin(`DROP DATABASE IF EXISTS "${emptyName}" WITH (FORCE)`);
  rmSync(home, { recursive: true, force: true });
});

describe("quarkino install, on an empty database (AC1)", () => {
  it("migrates, syncs, bootstraps, applies the recipes, and exits 0", async () => {
    expect(first.status, first.stderr).toBe(0);
    const migrations = readdirSync(join(REPO, "prisma/migrations"), { withFileTypes: true }).filter(
      (entry) => entry.isDirectory(),
    );
    expect(first.stdout).toMatch(/^✓ Migrations: applied \S+/m);
    expect(await db.$queryRawUnsafe<unknown[]>(`SELECT 1 FROM "_prisma_migrations"`)).toHaveLength(
      migrations.length,
    );
    expect(await db.referenceDataLedger.count()).toBeGreaterThan(0);
    // #210: the migration that switches it off is for an instance already running.
    expect(await db.notificationChannel.findMany({ where: { type: "INBOX" } })).toEqual([
      expect.objectContaining({ isActive: true }),
    ]);
    const owner = await db.user.findUniqueOrThrow({ where: { email: OWNER } });
    expect(owner.role).toBe("ADMIN");
    const applied = await db.recipeApplication.findMany({
      select: { recipeId: true, status: true },
    });
    expect(applied).toEqual(
      expect.arrayContaining([
        { recipeId: "corporate-site", status: "APPLIED" },
        { recipeId: "demo-users", status: "APPLIED" },
      ]),
    );
    expect(first.stdout.trim().split("\n").at(-1)).toBe("✓ Installed.");
  });

  it("🔒 prints each generated password once, to stderr, and none it was given", () => {
    const shown = passwordsIn(first.stderr);
    // The owner's, and the two demo accounts that sign in: the developer's was given.
    expect(shown).toHaveLength(3);
    expect(new Set(shown).size).toBe(3);
    for (const password of shown) {
      expect(first.stderr.split(password)).toHaveLength(2);
      expect(first.stdout).not.toContain(password);
    }
    expect(first.stderr).toContain(`owner: ${OWNER}`);
    expect(first.stderr).toContain("recipe demo-users: ");
    expect(first.stderr).not.toContain(`developer: ${DEVELOPER}\npassword:`);
  });
});

describe("quarkino install, run again (AC2)", () => {
  it("reports alreadyInstalled, exits 0, and changes nothing", async () => {
    const before = await fingerprint(db);
    const again = quarkino([
      "install",
      "--owner-email",
      OWNER,
      "--developer-email",
      DEVELOPER,
      "--recipe",
      "corporate-site",
      "--recipe",
      "demo-users",
      "--allow-demo",
      "--json",
    ]);
    expect(again.status, again.stderr).toBe(0);
    const document = JSON.parse(again.stdout) as Record<string, unknown>;
    expect(validate(document), JSON.stringify(validate.errors)).toBe(true);
    expect(document.result).toMatchObject({ alreadyInstalled: true, migrated: [] });
    expect(document).not.toHaveProperty("credentials");
    expect(again.stderr).toContain("✓ Migrations: nothing pending.");
    expect(again.stderr).toContain("Already installed: nothing changed.");
    expect(await fingerprint(db)).toBe(before);
  }, 120_000);
});

describe("🔒 no secret it was given, printed by any command (AC6)", () => {
  beforeAll(() => {
    const envFile = join(home, "instance.env");
    quarkino(["data:sync"]);
    quarkino(["data:sync", "--json"]);
    quarkino(["recipe", "list"]);
    quarkino(["recipe", "plan", "corporate-site", "--json"]);
    quarkino(["recipe", "apply", "corporate-site"]);
    quarkino(["version", "--json"]);
    quarkino(["secrets:bootstrap"], { BOOTSTRAP_ENV_FILE: envFile });
    quarkino(["secrets:bootstrap", "--json"], { BOOTSTRAP_ENV_FILE: envFile });
    quarkino(["secrets:bootstrap", "--rotate", "JWT_SECRET"], { BOOTSTRAP_ENV_FILE: envFile });
    quarkino(["no-such-command"]);
    // A database that refuses the password, or takes any: either way, not printed.
    const refused = new URL(emptyUrl);
    refused.password = FAKE.DATABASE_PASSWORD;
    quarkino(["data:sync"], { DATABASE_URL: refused.toString() });
    quarkino(["install", "--owner-email", OWNER, "--json"], { DATABASE_URL: refused.toString() });
  }, 240_000);

  it.each(Object.entries(FAKE))("%s is on neither stream", (_key, value) => {
    const leaks = outputs
      .filter(({ stdout, stderr }) => `${stdout}\n${stderr}`.includes(value))
      .map(({ argv }) => argv.join(" "));
    expect(leaks).toEqual([]);
  });

  it("ended every process when its command did, closing what it opened", () => {
    const leaked = outputs
      .filter(({ stderr }) => stderr.includes("is still open; exiting anyway"))
      .map(({ argv }) => argv.join(" "));
    expect(leaked).toEqual([]);
  });

  it("ran every command", () => {
    const commands = new Set(outputs.map(({ argv }) => argv[0]));
    for (const command of ["install", "data:sync", "recipe", "version", "secrets:bootstrap"]) {
      expect(commands).toContain(command);
    }
  });
});

describe("quarkino install --json, with passwords to show (AC1, AC5)", () => {
  it("puts each generated password in credentials, once, and none on stderr", async () => {
    await resetDatabase();
    const run = await cli(
      [
        "install",
        "--owner-email",
        OWNER,
        "--developer-email",
        DEVELOPER,
        "--recipe",
        "demo-users",
        "--allow-demo",
        "--json",
      ],
      { env: {}, client: prisma },
    );
    expect(run.code, run.stderr.join("\n")).toBe(0);
    expect(run.stdout).toHaveLength(1);
    const document = run.json();
    expect(validate(document), JSON.stringify(validate.errors)).toBe(true);
    const credentials = document.credentials as {
      account: string;
      email: string;
      password: string;
    }[];
    expect(credentials.map(({ account, email }) => [account, email])).toEqual([
      ["owner", OWNER],
      ["developer", DEVELOPER],
      ["recipe demo-users", expect.stringMatching(/@example\.test$/)],
      ["recipe demo-users", expect.stringMatching(/@example\.test$/)],
    ]);
    const stdout = run.stdout.join("\n");
    const stderr = run.stderr.join("\n");
    for (const { password } of credentials) {
      expect(stdout.split(password)).toHaveLength(2);
      expect(stderr).not.toContain(password);
    }
    expect(JSON.stringify(document.result)).not.toMatch(/password/i);
  }, 120_000);
});

describe("an operator's language as the default (AC8, #1218)", () => {
  const LOCALES = join(import.meta.dirname, "../fixtures/locales");

  it("is accepted when QUARKINO_LOCALES_DIR holds it", async () => {
    await resetDatabase();
    const run = await cli(["install", "--owner-email", OWNER, "--default-locale", "de"], {
      env: { QUARKINO_LOCALES_DIR: LOCALES },
      client: prisma,
    });
    expect(run.code, run.lines.join("\n")).toBe(0);
    expect(await prisma.instanceBootstrap.findFirstOrThrow()).toMatchObject({
      defaultLocale: "de",
    });
  }, 120_000);

  it("is refused without it, naming the input", async () => {
    await resetDatabase();
    const run = await cli(["install", "--owner-email", OWNER, "--default-locale", "de"], {
      env: {},
      client: prisma,
    });
    expect(run.code).toBe(1);
    expect(run.stderr.join("\n")).toMatch(/✖ site\.defaultLocale: /);
    expect(await prisma.instanceBootstrap.count()).toBe(0);
  }, 120_000);
});
