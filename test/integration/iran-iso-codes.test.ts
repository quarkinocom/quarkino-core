import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

/**
 * Iran's ISO 3166-2 codes, renumbered on 2020-11-24, on a new install and on an
 * instance installed before the fix.
 *
 * The extract carried the old edition, in which IR-07 is Tehran; today IR-07 is
 * Fars and Tehran is IR-23. A new install now gets today's codes from
 * `geo.json`. An existing one is moved by the migration
 * `iran_iso_3166_2_codes`, which this file runs against a database put back
 * into the old numbering: provinces, the sync's ledger, the shipping and tax
 * zones and a shipping method's destination rule.
 */
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { syncReferenceData } = await import("../../src/data/reference/sync.js");
const { GEO } = await import("../../src/services/reference/geo-source.js");

/** Today's code → the old edition's, the migration's table read backwards. */
const OLD_OF: Record<string, string> = {
  "IR-03": "IR-01",
  "IR-04": "IR-02",
  "IR-24": "IR-03",
  "IR-10": "IR-04",
  "IR-16": "IR-05",
  "IR-18": "IR-06",
  "IR-23": "IR-07",
  "IR-14": "IR-08",
  "IR-06": "IR-10",
  "IR-19": "IR-11",
  "IR-20": "IR-12",
  "IR-11": "IR-13",
  "IR-07": "IR-14",
  "IR-08": "IR-15",
  "IR-12": "IR-16",
  "IR-05": "IR-17",
  "IR-17": "IR-18",
  "IR-01": "IR-19",
  "IR-15": "IR-20",
  "IR-02": "IR-21",
  "IR-00": "IR-22",
  "IR-22": "IR-23",
  "IR-13": "IR-24",
  "IR-21": "IR-25",
  "IR-25": "IR-26",
  "IR-27": "IR-27",
  "IR-26": "IR-28",
  "IR-29": "IR-29",
  "IR-09": "IR-30",
  "IR-30": "IR-32",
  "IR-28": "IR-61",
};

const migrationSql = readFileSync(
  join(
    "prisma/migrations",
    readdirSync("prisma/migrations").find((name) => name.endsWith("_iran_iso_3166_2_codes"))!,
    "migration.sql",
  ),
  "utf8",
);

const PLACES = ["reference.countries", "reference.divisions"];

async function iranProvinces() {
  const iran = await prisma.division.findFirstOrThrow({
    where: { level: "COUNTRY", countryCode: "IR" },
  });
  const rows = await prisma.division.findMany({
    where: { parentId: iran.id, level: "PROVINCE" },
    select: { id: true, name: true, isoCode: true },
  });
  return new Map(rows.map((row) => [row.name, row]));
}

/** Put the instance back the way a pre-fix install left it: old codes everywhere. */
async function backToOldNumbering() {
  for (const [current, old] of Object.entries(OLD_OF)) {
    await prisma.division.updateMany({
      where: { level: "PROVINCE", isoCode: current },
      data: { isoCode: `old:${old}` },
    });
    await prisma.referenceDataLedger.updateMany({
      where: { definition: "reference.divisions", rowKey: `PROVINCE:${current}` },
      data: { rowKey: `old:PROVINCE:${old}` },
    });
  }
  await prisma.$executeRawUnsafe(
    `UPDATE "divisions" SET "iso_code" = substring("iso_code" FROM 5) WHERE "iso_code" LIKE 'old:%'`,
  );
  await prisma.$executeRawUnsafe(
    `UPDATE "reference_data_ledger" SET "row_key" = substring("row_key" FROM 5) WHERE "row_key" LIKE 'old:%'`,
  );
}

const runMigration = () => prisma.$executeRawUnsafe(migrationSql);

beforeEach(async () => {
  await resetDatabase();
});

describe("Iran's ISO 3166-2 codes", () => {
  it("the extract carries today's numbering: IR-00 to IR-30, Tehran IR-23, Fars IR-07", () => {
    const iran = GEO.countries.find((country) => country.code === "IR")!;
    const codes = iran.subdivisions.map((s) => s.isoCode).sort();
    expect(codes).toEqual(Array.from({ length: 31 }, (_, i) => `IR-${String(i).padStart(2, "0")}`));
    const byName = new Map(iran.subdivisions.map((s) => [s.name, s.isoCode]));
    expect(byName.get("Tehrān")).toBe("IR-23");
    expect(byName.get("Fārs")).toBe("IR-07");
    expect(byName.get("Markazi")).toBe("IR-00");
    expect(byName.get("Alborz")).toBe("IR-30");
    expect(byName.get("Khorāsān-e Shomālī")).toBe("IR-28");
  });

  it("moves an old instance's provinces, ledger, zones and rules to today's codes, and the next sync adds nothing", async () => {
    expect((await syncReferenceData(prisma, { only: PLACES })).ok).toBe(true);
    await backToOldNumbering();
    const before = await iranProvinces();
    expect(before.get("Tehrān")!.isoCode).toBe("IR-07");
    expect(before.get("Fārs")!.isoCode).toBe("IR-14");

    // What an operator wrote against the old list: Tehran and Alborz, then Fars.
    const zone = await prisma.shippingZone.create({
      data: {
        name: "Tehran and Karaj",
        countryCodes: [],
        regionCodes: ["IR-07", "IR-32", "DE-BE"],
      },
    });
    const taxZone = await prisma.taxZone.create({
      data: {
        key: "ir-south",
        name: "Fars",
        countryCodes: ["IR"],
        regionCodes: ["ir-14"],
        postcodePrefixes: [],
      },
    });
    const method = await prisma.shippingMethod.create({
      data: {
        key: "courier",
        title: "Courier",
        deliveryType: "HOME_DELIVERY",
        rules: [
          { type: "weight_range", config: { max: 5 } },
          { type: "destination", config: { countries: ["IR"], regions: ["IR-07", "IR-14"] } },
        ],
      },
    });

    const ledgerHashes = async () =>
      new Map(
        (
          await prisma.referenceDataLedger.findMany({
            where: { definition: "reference.divisions", rowKey: { startsWith: "PROVINCE:IR-" } },
            select: { rowKey: true, hash: true },
          })
        ).map((row) => [row.rowKey, row.hash]),
      );
    const hashesBefore = await ledgerHashes();

    await runMigration();

    // Each province's ledger entry moved with it: the hash the sync recorded for
    // Tehran is now under Tehran's new key, not Hormozgan's.
    const hashesAfter = await ledgerHashes();
    for (const [current, old] of Object.entries(OLD_OF)) {
      expect(hashesAfter.get(`PROVINCE:${current}`), current).toBe(
        hashesBefore.get(`PROVINCE:${old}`),
      );
    }
    expect(hashesAfter.has("PROVINCE:IR-61")).toBe(false);

    const after = await iranProvinces();
    expect(after.get("Tehrān")!.isoCode).toBe("IR-23");
    expect(after.get("Fārs")!.isoCode).toBe("IR-07");
    expect(after.get("Alborz")!.isoCode).toBe("IR-30");
    // The same rows: an address or a zone naming the province by id is untouched.
    expect(after.get("Tehrān")!.id).toBe(before.get("Tehrān")!.id);

    expect(
      (await prisma.shippingZone.findUniqueOrThrow({ where: { id: zone.id } })).regionCodes,
    ).toEqual(["IR-23", "IR-30", "DE-BE"]);
    expect(
      (await prisma.taxZone.findUniqueOrThrow({ where: { id: taxZone.id } })).regionCodes,
    ).toEqual(["IR-07"]);
    expect(
      (await prisma.shippingMethod.findUniqueOrThrow({ where: { id: method.id } })).rules,
    ).toEqual([
      { type: "weight_range", config: { max: 5 } },
      { type: "destination", config: { countries: ["IR"], regions: ["IR-23", "IR-07"] } },
    ]);

    // The ledger follows the rows, so the next sync recognises every province
    // and creates no second Tehran.
    const report = await syncReferenceData(prisma, { only: PLACES });
    expect(report.ok).toBe(true);
    const divisions = report.definitions.find((d) => d.definition === "reference.divisions")!;
    expect(divisions.created).toEqual([]);
    expect(
      await prisma.division.count({ where: { level: "PROVINCE", isoCode: { startsWith: "IR-" } } }),
    ).toBe(31);
  });

  it("keeps an operator's rename of a province through the move and the next sync", async () => {
    await syncReferenceData(prisma, { only: PLACES });
    await backToOldNumbering();
    const tehran = (await iranProvinces()).get("Tehrān")!;
    await prisma.division.update({ where: { id: tehran.id }, data: { name: "Tehran" } });

    await runMigration();
    await syncReferenceData(prisma, { only: PLACES });

    const row = await prisma.division.findUniqueOrThrow({ where: { id: tehran.id } });
    expect(row).toMatchObject({ name: "Tehran", isoCode: "IR-23" });
  });

  it("changes nothing on an instance that already has today's codes, however often it runs", async () => {
    await syncReferenceData(prisma, { only: PLACES });
    // IR-07 is Fars here, and must stay so.
    const zone = await prisma.shippingZone.create({
      data: { name: "Fars", countryCodes: [], regionCodes: ["IR-07"] },
    });
    const snapshot = async () => ({
      provinces: [...(await iranProvinces()).values()].map((p) => `${p.name}=${p.isoCode}`).sort(),
      zone: (await prisma.shippingZone.findUniqueOrThrow({ where: { id: zone.id } })).regionCodes,
      ledger: (
        await prisma.referenceDataLedger.findMany({
          where: { definition: "reference.divisions", rowKey: { startsWith: "PROVINCE:IR-" } },
          select: { rowKey: true },
        })
      )
        .map((row) => row.rowKey)
        .sort(),
    });
    const before = await snapshot();
    await runMigration();
    await runMigration();
    expect(await snapshot()).toEqual(before);
    expect(before.zone).toEqual(["IR-07"]);
  });

  it("moves an old instance once: a second run leaves today's codes alone", async () => {
    await syncReferenceData(prisma, { only: PLACES });
    await backToOldNumbering();
    await runMigration();
    const once = [...(await iranProvinces()).values()].map((p) => `${p.name}=${p.isoCode}`).sort();
    await runMigration();
    const twice = [...(await iranProvinces()).values()].map((p) => `${p.name}=${p.isoCode}`).sort();
    expect(twice).toEqual(once);
  });

  it("changes nothing on an instance without Iran's provinces", async () => {
    await expect(runMigration()).resolves.toBeDefined();
    expect(await prisma.division.count()).toBe(0);
  });
});
