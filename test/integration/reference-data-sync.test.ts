import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../src/generated/prisma/client.js";
import { syncReferenceData, assertSynced } from "../../src/data/reference/sync.js";
import { defineReferenceData } from "../../src/data/reference/define.js";
import { cli } from "../helpers/cli.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import {
  fixtureRows,
  fixtureSettings,
  fixtureUnits,
  referenceFixtureModule,
  resetFixtureRows,
} from "../fixtures/reference-data/module.js";

/**
 * The reference-data sync against a real database (M71 T71.2).
 *
 * The definitions are two fixtures (`test/fixtures/reference-data/module.ts`)
 * contributed by a module that exists only here, so the engine is tested
 * apart from what the core syncs. "A new release" is the test editing the
 * rows the fixture declares between two syncs.
 *
 * The kernel contributes its own definitions since T71.3, so a test about the
 * engine names the fixture's with `only`; the tests about composition (AC8,
 * AC9) run whatever the module list brings, kernel included.
 */

const FIXTURE_KEYS = ["fixture.settings", "fixture.units"];
const withFixture = () => ({ modules: [referenceFixtureModule()], only: FIXTURE_KEYS });

/** A client that reports every statement it sends, for AC2. */
const queries: string[] = [];
const spied = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  log: [{ emit: "event", level: "query" }],
});
spied.$on("query", (event) => queries.push(event.query));

const setting = (key: string) => prisma.setting.findUnique({ where: { key } });
const unit = (key: string) => prisma.unitOfMeasure.findUnique({ where: { key } });

beforeEach(async () => {
  await resetDatabase();
  resetFixtureRows();
  queries.length = 0;
});

afterAll(async () => {
  await spied.$disconnect();
});

describe("syncReferenceData (M71 T71.2)", () => {
  it("creates every row of every enabled definition on an empty database (AC1)", async () => {
    // The reset writes the inventory vocabulary through the sync (T71.11), so
    // the ledger already holds those rows' entries.
    const ledgerBefore = await prisma.referenceDataLedger.count();
    const report = await syncReferenceData(prisma, withFixture());
    expect(report.ok).toBe(true);
    expect(report.definitions.map((d) => [d.definition, d.rows, d.created.length])).toEqual([
      ["fixture.settings", 2, 2],
      ["fixture.units", 2, 2],
    ]);
    expect(await setting("fixture_alpha")).toMatchObject({ label: "Alpha", value: "first" });
    expect((await unit("fixture_pound"))?.ratioToBase.toString()).toBe("453.59237");
    // Every row the sync wrote is in the ledger, and nothing else is.
    expect(await prisma.referenceDataLedger.count()).toBe(ledgerBefore + 4);
    expect(
      await prisma.referenceDataLedger.count({ where: { definition: { in: FIXTURE_KEYS } } }),
    ).toBe(4);
  });

  it("changes nothing on a second run, and sends no write at all (AC2)", async () => {
    await syncReferenceData(spied, withFixture());
    queries.length = 0;
    const second = await syncReferenceData(spied, withFixture());

    for (const definition of second.definitions) {
      expect(definition.unchanged, definition.definition).toHaveLength(definition.rows);
      expect(
        definition.created.length +
          definition.converged.length +
          definition.defaultUpdated.length +
          definition.customised.length +
          definition.deletedByOperator.length,
      ).toBe(0);
    }
    // The spy saw the reads, which proves it was listening.
    expect(queries.some((query) => /^SELECT/i.test(query.trim()))).toBe(true);
    expect(queries.filter((query) => /^(UPDATE|INSERT|DELETE)\b/i.test(query.trim()))).toEqual([]);
  });

  it("converges a field the code owns, whatever the operator edited (AC3)", async () => {
    await syncReferenceData(prisma, withFixture());
    // The operator edits the value (a default field) ...
    await prisma.setting.update({ where: { key: "fixture_alpha" }, data: { value: "mine" } });
    // ... and a release changes the label (a converge field).
    fixtureRows.settings[0]!.label = "Alpha, renamed by the code";

    const report = await syncReferenceData(prisma, withFixture());
    const settings = report.definitions[0]!;
    expect(settings.converged).toEqual(["fixture_alpha"]);
    expect(settings.customised).toEqual(["fixture_alpha"]);
    expect(await setting("fixture_alpha")).toMatchObject({
      label: "Alpha, renamed by the code",
      value: "mine",
    });
  });

  it("leaves a default the operator edited, and says so (AC4)", async () => {
    await syncReferenceData(prisma, withFixture());
    await prisma.unitOfMeasure.update({
      where: { key: "fixture_pound" },
      data: { name: "Pound (lb)" },
    });
    fixtureRows.units[1]!.name = "Pound avoirdupois";

    const report = await syncReferenceData(prisma, withFixture());
    expect(report.definitions[1]!.customised).toEqual(["fixture_pound"]);
    expect((await unit("fixture_pound"))?.name).toBe("Pound (lb)");
  });

  it("moves an untouched default to the newer one, and remembers it (AC5)", async () => {
    await syncReferenceData(prisma, withFixture());
    const before = await prisma.referenceDataLedger.findUniqueOrThrow({
      where: { definition_rowKey: { definition: "fixture.units", rowKey: "fixture_gram" } },
    });
    fixtureRows.units[0]!.name = "Gramme";
    fixtureRows.units[0]!.decimals = 2;

    const report = await syncReferenceData(prisma, withFixture());
    expect(report.definitions[1]!.defaultUpdated).toEqual(["fixture_gram"]);
    expect(await unit("fixture_gram")).toMatchObject({ name: "Gramme", decimals: 2 });
    const after = await prisma.referenceDataLedger.findUniqueOrThrow({
      where: { definition_rowKey: { definition: "fixture.units", rowKey: "fixture_gram" } },
    });
    expect(after.hash).not.toBe(before.hash);
    // And the newer default is now the one an edit is measured against.
    const third = await syncReferenceData(prisma, withFixture());
    expect(third.definitions[1]!.unchanged).toContain("fixture_gram");
  });

  it("never recreates a row the operator deleted, and creates a new key once (AC6)", async () => {
    await syncReferenceData(prisma, withFixture());
    await prisma.setting.delete({ where: { key: "fixture_beta" } });

    const afterDelete = await syncReferenceData(prisma, withFixture());
    expect(afterDelete.definitions[0]!.deletedByOperator).toEqual(["fixture_beta"]);
    expect(await setting("fixture_beta")).toBeNull();

    fixtureRows.settings.push({
      key: "fixture_gamma",
      group: "fixture",
      type: "TEXT",
      label: "Gamma",
      value: "new in this release",
    });
    const release = await syncReferenceData(prisma, withFixture());
    expect(release.definitions[0]!.created).toEqual(["fixture_gamma"]);
    const again = await syncReferenceData(prisma, withFixture());
    expect(again.definitions[0]!.created).toEqual([]);
    expect(await prisma.setting.count({ where: { key: "fixture_gamma" } })).toBe(1);
  });

  it("applies a definition after the ones it depends on (AC7)", async () => {
    // Contributed in the wrong order on purpose.
    const report = await syncReferenceData(prisma, {
      modules: [referenceFixtureModule([fixtureUnits, fixtureSettings])],
      only: FIXTURE_KEYS,
    });
    expect(report.definitions.map((d) => d.definition)).toEqual([
      "fixture.settings",
      "fixture.units",
    ]);
  });

  it("rolls back a definition that throws, keeps the others, and exits non-zero (AC8)", async () => {
    let created = 0;
    const breaks = defineReferenceData({
      ...fixtureSettings,
      key: "fixture.breaks",
      rows: async () => [
        { key: "fixture_breaks_one", fields: { group: "g", type: "TEXT", label: "one", value: 1 } },
        { key: "fixture_breaks_two", fields: { group: "g", type: "TEXT", label: "two", value: 2 } },
      ],
      store: {
        ...fixtureSettings.store,
        async create(tx, row) {
          created += 1;
          if (created === 2) throw new Error("the second row cannot be written");
          await fixtureSettings.store.create(tx, row);
        },
      },
    });
    const dependent = defineReferenceData({
      ...fixtureUnits,
      key: "fixture.after-breaks",
      dependsOn: ["fixture.breaks"],
    });
    const modules = [referenceFixtureModule([fixtureSettings, breaks, dependent])];

    const report = await syncReferenceData(prisma, { modules });
    expect(report.ok).toBe(false);
    expect(report.failed).toEqual([
      { definition: "fixture.breaks", error: "the second row cannot be written" },
    ]);
    expect(report.skipped).toEqual([
      { definition: "fixture.after-breaks", because: "fixture.breaks" },
    ]);
    // The first row was written inside the transaction, and is gone with it.
    expect(created).toBe(2);
    expect(await setting("fixture_breaks_one")).toBeNull();
    expect(
      await prisma.referenceDataLedger.count({ where: { definition: "fixture.breaks" } }),
    ).toBe(0);
    // The definition before it stands.
    expect(await setting("fixture_alpha")).not.toBeNull();
    expect(() => assertSynced(report)).toThrow(/fixture\.breaks: the second row cannot be written/);

    // The command turns the same report into a non-zero exit.
    await resetDatabase();
    created = 0;
    const failed = await cli(["data:sync"], { client: prisma, modules });
    expect(failed.code).toBe(1);
    expect(failed.lines).toContain("✖ fixture.breaks: the second row cannot be written");
    const fixture = withFixture();
    const synced = await cli(["data:sync", "--only", fixture.only.join(",")], {
      client: prisma,
      modules: fixture.modules,
    });
    expect(synced.code, synced.lines.join("\n")).toBe(0);
    // Three syncs, a reset of the database and two runs of the command. It took
    // 15.3 s on the runner beside another job (pipeline 8032, job 41457); timed
    // out, it was still writing when the next case reset the tables under it.
  }, 60_000);

  it("runs a module's definitions only while it is enabled, and catches up later (AC9)", async () => {
    const without = await syncReferenceData(prisma, { modules: ["content"] });
    expect(without.definitions.map((d) => d.definition)).not.toContain("fixture.settings");
    expect(await setting("fixture_alpha")).toBeNull();

    // "Enable the shop later": the next sync brings the module's rows in.
    const later = await syncReferenceData(prisma, {
      modules: ["content", referenceFixtureModule()],
    });
    expect(later.definitions.find((d) => d.definition === "fixture.settings")?.created).toEqual([
      "fixture_alpha",
      "fixture_beta",
    ]);
  });

  it("🔒 keeps keys and hashes in the ledger, never a value (AC10)", async () => {
    fixtureRows.settings[0]!.value = "s3cr3t-token-value";
    await syncReferenceData(prisma, withFixture());
    const entries = await prisma.referenceDataLedger.findMany();
    expect(entries.length).toBeGreaterThan(0);
    expect(JSON.stringify(entries)).not.toContain("s3cr3t-token-value");
    for (const entry of entries) expect(entry.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("never overwrites a row that was there before the ledger with other values", async () => {
    // An instance upgraded into M71: the row came from the old seed, and
    // nobody can tell an operator's edit from an older default.
    await prisma.setting.create({
      data: { key: "fixture_alpha", group: "fixture", type: "TEXT", label: "Alpha", value: "old" },
    });
    const first = await syncReferenceData(prisma, withFixture());
    expect(first.definitions[0]!.customised).toEqual(["fixture_alpha"]);
    const entry = await prisma.referenceDataLedger.findUniqueOrThrow({
      where: { definition_rowKey: { definition: "fixture.settings", rowKey: "fixture_alpha" } },
    });
    expect(entry.hash).toBeNull();

    fixtureRows.settings[0]!.value = "a newer default";
    await syncReferenceData(prisma, withFixture());
    expect((await setting("fixture_alpha"))?.value).toBe("old");
  });
});
