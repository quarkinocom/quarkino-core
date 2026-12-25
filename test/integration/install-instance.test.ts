import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  assertSchemaCurrent,
  InstallFailedError,
  installInstance,
  MIGRATIONS_DIR,
  upgradeInstance,
  type InstallOptions,
} from "../../src/data/install.js";
import { fieldsHash } from "../../src/data/reference/ledger.js";
import { PROVISIONED_SECRETS } from "../../src/services/settings/secret-settings.js";
import { isSecretEnvelope } from "../../src/lib/crypto/secret-box.js";
import { cli } from "../helpers/cli.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import {
  KERNEL_TABLES,
  MODULE_TABLES,
  pinText,
  snapshotTables,
  withoutRestoredRows,
} from "../helpers/reference-parity.js";
import { shippedSettings } from "../helpers/shipped-settings.js";
import { fingerprint, tableDigests } from "../helpers/table-fingerprint.js";
import { composeFirstParty } from "../helpers/composition.js";
import { useLocalMedia } from "../helpers/local-media.js";

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

// The recipes here name placeholder images, which are stored when they are (#192).
useLocalMedia();

vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

/**
 * `installInstance` and `upgradeInstance` (M71 T71.10): the two entry points
 * M74's CLI wraps, end to end on the test database.
 */

const OWNER = "owner@install.example.test";
/** The pins an install's reference data is held to (`reference-data-{kernel,modules}.test.ts`). */
const PINNED_KERNEL = "../fixtures/reference-data/kernel.json";
const PINNED_MODULES = "../fixtures/reference-data/modules.json";
const TABLES = { ...KERNEL_TABLES, ...MODULE_TABLES };
const install = (options: Partial<InstallOptions> = {}) =>
  installInstance(prisma, {
    bootstrap: { owner: { email: OWNER } },
    modules: "all",
    ...options,
  });

async function failure(run: Promise<unknown>): Promise<InstallFailedError> {
  const error = await run.then(
    () => null,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(InstallFailedError);
  return error as InstallFailedError;
}

/** A copy of this build's migrations, changed by `edit`. */
function migrationsWith(edit: (dir: string) => void): string {
  const dir = mkdtempSync(join(tmpdir(), "quarkino-migrations-"));
  cpSync(MIGRATIONS_DIR, dir, { recursive: true });
  edit(dir);
  return dir;
}

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

beforeEach(async () => {
  await resetDatabase();
}, 60_000);

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("installInstance (M71 T71.10)", () => {
  it("writes the reference data the old seed did, but for what D-003 made a recipe's (AC1)", async () => {
    // What the old seed wrote, bar what D-003 made a recipe's, is pinned since
    // M71 T71.11: `kernel.json` and `modules.json`, each taken from the sync on
    // the run that last compared it with the seed. An install writes their
    // union, through bootstrap, and nothing else in those tables.
    const keys = (await shippedSettings()).map((setting) => setting.key);
    await withoutRestoredRows(prisma);
    // The default mail channel is the environment's, not the code's: the one
    // `reference-data-kernel.test.ts` took the kernel pin in.
    vi.stubEnv("SMTP_HOST", "smtp.example.com");
    vi.stubEnv("SMTP_USER", "mailer@example.com");
    vi.stubEnv("SMTP_PASS", "the-relay-password");
    vi.stubEnv("EMAIL_FROM", "orders@example.com");
    // The seed's site was called "Quarkino Demo": a bootstrap input now.
    const report = await install({
      bootstrap: { owner: { email: OWNER }, site: { name: "Quarkino Demo" } },
    });
    expect(report.recipes).toEqual([]);
    const installed = JSON.parse(pinText(await snapshotTables(prisma, TABLES, keys))) as Record<
      string,
      Record<string, unknown>
    >;

    const pinned = [PINNED_KERNEL, PINNED_MODULES].map(
      (file) =>
        JSON.parse(readFileSync(join(import.meta.dirname, file), "utf8")) as Record<
          string,
          Record<string, unknown>
        >,
    );
    const union: Record<string, Record<string, unknown>> = {};
    for (const pin of pinned) {
      for (const [table, rows] of Object.entries(pin)) union[table] = { ...union[table], ...rows };
    }
    // Reach: both pins hold rows, and the install wrote every table they name.
    expect(Object.keys(union).length).toBeGreaterThan(20);
    expect(Object.keys(installed).sort()).toEqual(Object.keys(union).sort());
    expect(installed).toEqual(union);
  }, 300_000);

  it("🔒 mints the instance's own secrets, encrypted, and reports only their keys", async () => {
    const report = await install();
    expect(report.secretsGenerated.sort()).toEqual(
      PROVISIONED_SECRETS.map((spec) => spec.key).sort(),
    );
    for (const { key } of PROVISIONED_SECRETS) {
      const row = await prisma.setting.findUniqueOrThrow({ where: { key } });
      expect(isSecretEnvelope(String(row.value)), key).toBe(true);
    }
    expect(JSON.stringify(report)).not.toMatch(/"value"/);

    // Never replaced: a second run generates nothing.
    const again = await install();
    expect(again.bootstrap.alreadyBootstrapped).toBe(true);
    expect(again.secretsGenerated).toEqual([]);
  }, 120_000);

  it("applies the recipes asked for, in order, after bootstrap", async () => {
    const report = await install({ recipes: ["corporate-site", "demo-users"] });
    expect(report.recipes.map((applied) => applied.recipeId)).toEqual([
      "corporate-site",
      "demo-users",
    ]);
    expect(report.recipes[1]!.credentials.map((credential) => credential.email)).toEqual([
      "editor@example.test",
      "support@example.test",
    ]);
    const applications = await prisma.recipeApplication.findMany({
      select: { recipeId: true, status: true },
      orderBy: { recipeId: "asc" },
    });
    expect(applications).toEqual([
      { recipeId: "corporate-site", status: "APPLIED" },
      { recipeId: "demo-users", status: "APPLIED" },
    ]);
  }, 120_000);

  it("gives a recipe the site's name the install was given, not its placeholder (#192)", async () => {
    await install({
      bootstrap: { owner: { email: OWNER }, site: { name: "Acme Tiles" } },
      recipes: ["corporate-site"],
    });
    const title = await prisma.setting.findUniqueOrThrow({ where: { key: "site_title" } });
    expect(title.value).toBe("Acme Tiles");
  }, 120_000);

  it("keeps a site name given to the recipe itself, and the placeholder when none is named (#192)", async () => {
    await install({
      bootstrap: { owner: { email: OWNER }, site: { name: "Acme Tiles" } },
      recipes: ["corporate-site"],
      inputs: { "corporate-site": { siteName: "Acme Tiles and Stone" } },
    });
    const title = async () =>
      (await prisma.setting.findUniqueOrThrow({ where: { key: "site_title" } })).value;
    expect(await title()).toBe("Acme Tiles and Stone");

    await resetDatabase();
    await install({ recipes: ["corporate-site"] });
    expect(await title()).toBe("Example Company");
  }, 120_000);

  it("on an installed instance, syncs as an upgrade would and applies what is new", async () => {
    await install();
    const report = await install({ recipes: ["demo-users"] });
    expect(report.bootstrap.alreadyBootstrapped).toBe(true);
    expect(report.sync?.ok).toBe(true);
    expect(report.recipes.map((applied) => applied.recipeId)).toEqual(["demo-users"]);
  }, 120_000);

  it("names the phase that failed, with what the phases before it did (AC6)", async () => {
    const noOwner = await failure(installInstance(prisma, { bootstrap: {}, modules: "all" }));
    expect(noOwner.phase).toBe("bootstrap");
    expect(noOwner.message).toMatch(/^bootstrap: .*owner\.email/s);

    const unknown = await failure(install({ recipes: ["corporate-site", "no-such-recipe"] }));
    expect(unknown.phase).toBe("recipe:no-such-recipe");
    expect(unknown.message).toBe('recipe:no-such-recipe: no first-party recipe "no-such-recipe"');
    // What ran before it stands, and the report says so.
    expect((unknown.report.recipes as Array<{ recipeId: string }>).map((r) => r.recipeId)).toEqual([
      "corporate-site",
    ]);
    expect(unknown.report.bootstrap).toMatchObject({
      alreadyBootstrapped: false,
      owner: { email: OWNER },
    });
  }, 120_000);
});

describe("the schema check (M71 T71.10 AC2)", () => {
  it("passes on a database at exactly this build's migrations", async () => {
    await expect(assertSchemaCurrent(prisma)).resolves.toBeUndefined();
  });

  it("refuses a migration this build has and the database does not: run migrations first", async () => {
    const dir = migrationsWith((copy) => {
      mkdirSync(join(copy, "29991231000000_not_yet_applied"));
      writeFileSync(join(copy, "29991231000000_not_yet_applied", "migration.sql"), "SELECT 1;");
    });
    scratch.push(dir);
    const before = await fingerprint(prisma);

    // One at a time: both started at once, the second could reject while the
    // first was awaited, with nothing awaiting it yet (an unhandled rejection).
    for (const run of [
      () => install({ migrations: dir }),
      () => upgradeInstance(prisma, { migrations: dir }),
    ]) {
      const error = await failure(run());
      expect(error.phase).toBe("schema");
      expect(error.message).toBe(
        "schema: Run `quarkino upgrade`, which applies them.\n" +
          "  29991231000000_not_yet_applied is not applied",
      );
    }
    // Neither writes before it checks.
    expect(await fingerprint(prisma)).toBe(before);
  });

  it("refuses a database migrated by a newer build: the other direction", async () => {
    let removed = "";
    const dir = migrationsWith((copy) => {
      removed = readdirSync(copy)
        .filter((name) => /^\d{14}_/.test(name))
        .sort()
        .at(-1)!;
      rmSync(join(copy, removed), { recursive: true });
    });
    scratch.push(dir);
    const error = await failure(upgradeInstance(prisma, { migrations: dir }));
    expect(error.message).toBe(
      "schema: The database is newer than this build: deploy the release that migrated it.\n" +
        `  ${removed} is applied, and this build does not have it`,
    );
  });

  it("exits non-zero from the commands, naming the phase (AC2, AC6)", async () => {
    const out = await cli(["install", "--recipe", "no-such-recipe"], { env: {}, client: prisma });
    expect(out.code).toBe(1);
    expect(out.lines).toEqual([
      "✖ bootstrap: Bootstrap refused its inputs; nothing was written:",
      "  ✖ owner.email: is required. There is no default owner account, ever",
      "The phases before it are done. Fix the cause and run it again to continue.",
    ]);

    const upgrade = await cli(["upgrade"], { env: { ...process.env }, client: prisma });
    expect(upgrade.code).toBe(1);
    expect(upgrade.stderr[0]).toMatch(/^✖ adopt: This database has no instance to upgrade/);
  });
});

describe("upgradeInstance (M71 T71.10)", () => {
  it("holds T71.2's rules end to end: converged, customised, updated, deleted (AC3)", async () => {
    await install();
    // A grant a system role must hold, removed; its name, changed by the operator.
    const editor = await prisma.role.findUniqueOrThrow({
      where: { key: "editor" },
      include: { capabilities: true },
    });
    const dropped = editor.capabilities[0]!.capability;
    await prisma.roleCapability.deleteMany({ where: { roleId: editor.id, capability: dropped } });
    await prisma.role.update({ where: { key: "support" }, data: { name: "Help desk" } });
    // A default an older release wrote and nobody touched since: the row and
    // the ledger agree on a name that is no longer the code's.
    const fields = ["isDefault", "name", "taxExempt", "priceDisplayMode", "sortOrder"];
    await prisma.customerGroup.update({ where: { key: "default" }, data: { name: "Old retail" } });
    await prisma.referenceDataLedger.update({
      where: {
        definition_rowKey: { definition: "commerce.customer-groups", rowKey: "default" },
      },
      data: {
        hash: fieldsHash(
          {
            isDefault: true,
            name: "Old retail",
            taxExempt: false,
            priceDisplayMode: "INCLUSIVE",
            sortOrder: 0,
          },
          fields,
        ),
      },
    });
    // A row the operator deleted.
    await prisma.taxClass.delete({ where: { key: "exempt" } });

    const report = await upgradeInstance(prisma, { modules: "all" });
    const of = (definition: string) =>
      report.sync.definitions.find((applied) => applied.definition === definition)!;

    expect(of("authz.system-roles").converged).toContain("editor");
    const held = await prisma.roleCapability.findMany({ where: { roleId: editor.id } });
    expect(held.map((grant) => grant.capability)).toContain(dropped);

    expect(of("authz.system-roles").customised).toEqual(["support"]);
    expect((await prisma.role.findUniqueOrThrow({ where: { key: "support" } })).name).toBe(
      "Help desk",
    );

    expect(of("commerce.customer-groups").defaultUpdated).toEqual(["default"]);
    expect((await prisma.customerGroup.findUniqueOrThrow({ where: { key: "default" } })).name).toBe(
      "Retail",
    );

    expect(of("tax.classes").deletedByOperator).toEqual(["exempt"]);
    expect(await prisma.taxClass.count({ where: { key: "exempt" } })).toBe(0);
  }, 120_000);

  it("runs no recipe and creates or changes no account (AC4)", async () => {
    await install({ recipes: ["corporate-site"] });
    const before = await tableDigests(prisma);
    const report = await upgradeInstance(prisma, { modules: "all" });
    expect(report.adopted).toBeNull();
    const after = await tableDigests(prisma);
    for (const table of [
      "users",
      "role_assignments",
      "password_history",
      "recipe_applications",
      "recipe_records",
      "entries",
    ]) {
      expect(after.get(table), table).toBe(before.get(table));
    }
  }, 120_000);

  it("🔴 F-038: takes a secret setting's recorded value out of the history, once", async () => {
    await install();
    // A history row as the capture wrote it before F-038: a secret in clear.
    const [secret] = PROVISIONED_SECRETS;
    const record = await prisma.changeRecord.create({
      data: {
        batchId: "batch-f038",
        targetType: "setting",
        targetId: secret.key,
        operation: "UPDATE",
        actorId: "system",
        actorKind: "SYSTEM",
        fields: {
          create: { field: "value", oldValue: "typed-in-clear", newValue: "typed-again" },
        },
      },
    });

    const first = await upgradeInstance(prisma, { modules: "all" });
    expect(first.secretHistoryScrubbed).toBe(1);
    expect(
      await prisma.changeField.findFirstOrThrow({ where: { changeRecordId: record.id } }),
    ).toMatchObject({ valuesRecorded: false, oldValue: null, newValue: null });
    expect((await upgradeInstance(prisma, { modules: "all" })).secretHistoryScrubbed).toBe(0);
  }, 300_000);

  it("adopts an instance the old seed installed, keeping the currency it chose", async () => {
    // Such an instance holds everything an install writes, and neither the
    // record nor the ledger: the seed kept neither. The seed itself is retired
    // (M71 T71.11), so the instance is made the way it looked: installed, then
    // with the two taken away.
    await install({ bootstrap: { owner: { email: "legacy.admin@install.example.test" } } });
    await prisma.instanceBootstrap.deleteMany();
    await prisma.referenceDataLedger.deleteMany();
    expect(await prisma.instanceBootstrap.count()).toBe(0);
    // The operator moved the shop to rials and deleted the euro.
    await prisma.currency.upsert({
      where: { code: "IRR" },
      update: { isDefault: true },
      create: { code: "IRR", name: "Iranian rial", symbol: "﷼", minorUnit: 0, isDefault: true },
    });
    await prisma.currency.updateMany({
      where: { code: { not: "IRR" } },
      data: { isDefault: false },
    });
    await prisma.currency.delete({ where: { code: "EUR" } });
    await prisma.setting.update({ where: { key: "site_title" }, data: { value: "Rial Shop" } });
    const users = (await tableDigests(prisma)).get("users");

    const out = await cli(["upgrade"], { env: { ...process.env }, client: prisma });
    expect(out.code, out.lines.join("\n")).toBe(0);
    expect(out.stdout).toContain(
      '✓ Adopted an instance installed before bootstrap was recorded: "Rial Shop", en, IRR.',
    );

    const record = await prisma.instanceBootstrap.findUniqueOrThrow({
      where: { id: "instance" },
      include: { owner: { select: { email: true } } },
    });
    expect([
      record.owner?.email,
      record.siteName,
      record.defaultLocale,
      record.baseCurrency,
    ]).toEqual(["legacy.admin@install.example.test", "Rial Shop", "en", "IRR"]);
    // The sync kept the rial as the default and did not bring the euro back.
    expect(await prisma.currency.count({ where: { code: "EUR" } })).toBe(0);
    expect((await prisma.currency.findFirstOrThrow({ where: { isDefault: true } })).code).toBe(
      "IRR",
    );
    expect((await tableDigests(prisma)).get("users")).toBe(users);

    // Once: the next upgrade has a record and adopts nothing.
    expect((await upgradeInstance(prisma)).adopted).toBeNull();
  }, 300_000);
});
