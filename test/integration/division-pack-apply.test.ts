import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import {
  applyPacks,
  applyPacksWith,
  bySource,
  fixturePack,
  namesOf,
  plantIran,
} from "../helpers/division-packs.js";
import {
  ADOPTED_LEDGER,
  PackConflicts,
  packDefinitionKey,
} from "../../src/services/geo/packs/apply.js";
import {
  planPackRemoval,
  removePack,
} from "../../src/repositories/geo/division-pack.repository.js";
import type { DivisionPack, PackRow } from "../../src/services/geo/packs/format.js";

/**
 * Applying a division pack through the reference-data engine (the proposal's
 * §5.3 and step 4): what an install writes, what an update moves and what it
 * keeps, and what an uninstall deletes, retires and forgets.
 */

let tree: Awaited<ReturnType<typeof plantIran>>;

beforeEach(async () => {
  await resetDatabase();
  tree = await plantIran(["IR-23", "IR-07"]);
});

/** The fixture at a newer version, with `change` applied to its rows. */
function newer(change: (rows: PackRow[]) => PackRow[]): DivisionPack {
  const pack = fixturePack();
  return { ...pack, version: "2027.2.1", rows: change(structuredClone(pack.rows)) };
}

const report = async (...packs: DivisionPack[]) => {
  const sync = await applyPacks(...packs);
  expect(sync.failed).toEqual([]);
  return sync.definitions.at(-1)!;
};

describe("installing a division pack", () => {
  it("creates its places under the kernel's provinces, which it binds and never duplicates", async () => {
    const first = await report(fixturePack());
    // Four places made; the two provinces are the kernel's, and only gain their Persian names.
    expect(first.created).toEqual(["wd:Q10", "wd:Q11", "wd:Q12", "wd:Q20"]);
    expect(first.defaultUpdated).toEqual(["wd:Q1", "wd:Q2"]);

    // Still two provinces: bound by ISO code, not created beside the kernel's.
    expect(await prisma.division.count({ where: { level: "PROVINCE" } })).toBe(2);
    const tehranProvince = tree.provinces.get("IR-23")!;
    const bound = await prisma.division.findUniqueOrThrow({ where: { id: tehranProvince.id } });
    // The kernel's row stays the kernel's: no pack mark, its own base name. The pack adds its Persian name.
    expect(bound).toMatchObject({ packKey: null, sourceKey: null, name: "Tehran" });
    expect(await namesOf(bound.id)).toEqual({ name: "Tehran", fa: "تهران" });

    const city = await bySource("wd:Q10");
    expect(city).toMatchObject({
      level: "CITY",
      parentId: tehranProvince.id,
      packKey: "test-ir",
      isActive: true,
      depth: 3,
      path: `/${tree.asia.id}/${tree.iran.id}/${tehranProvince.id}/`,
    });
    expect(Number(city.latitude)).toBe(35.6892);
    expect(await namesOf(city.id)).toEqual({ name: "Tehran", fa: "تهران" });
    const neighbourhood = await bySource("wd:Q20");
    expect(neighbourhood).toMatchObject({ parentId: city.id, depth: 4 });
    // The search column folds the Persian name in, through the translation triggers.
    expect(neighbourhood.searchText).toContain("تجریش");
  });

  it("installed twice writes nothing the second time", async () => {
    await report(fixturePack());
    const before = await prisma.division.count();
    const again = await report(fixturePack());
    expect(again.created).toEqual([]);
    expect(again.unchanged).toHaveLength(6);
    expect(await prisma.division.count()).toBe(before);
    expect(await prisma.translation.count({ where: { entityType: "division" } })).toBe(6);
  });

  it("adopts a place an operator already made under the same parent, rather than colliding with it", async () => {
    const own = await prisma.division.create({
      data: {
        level: "CITY",
        name: "Shiraz",
        parentId: tree.provinces.get("IR-07")!.id,
        path: `/${tree.asia.id}/${tree.iran.id}/${tree.provinces.get("IR-07")!.id}/`,
        depth: 3,
      },
    });
    await report(fixturePack());
    expect(await prisma.division.count({ where: { name: "Shiraz" } })).toBe(1);
    // It gains the pack's key, so a later version finds it; it stays the operator's.
    expect(await prisma.division.findUniqueOrThrow({ where: { id: own.id } })).toMatchObject({
      sourceKey: "wd:Q12",
      packKey: null,
    });
    // A later version leaves it as the operator made it.
    await report(fixturePack());
    await report(
      newer((rows) =>
        rows.map((row) =>
          row.key === "wd:Q12" ? { ...row, names: { en: "Shiraz", fa: "شهر شیراز" } } : row,
        ),
      ),
    );
    expect(await namesOf(own.id)).toEqual({ name: "Shiraz" });
  });

  it("refuses, by name, a place another source already keys, and writes nothing", async () => {
    // An import's place under the same parent with the pack's name: re-keying it
    // would cut it from the import that wrote it, and inserting beside it breaks
    // the tree's (parent, level, name) rule.
    const imported = await prisma.division.create({
      data: {
        level: "CITY",
        name: "Shiraz",
        sourceKey: "custom:shiraz",
        parentId: tree.provinces.get("IR-07")!.id,
        path: `/${tree.asia.id}/${tree.iran.id}/${tree.provinces.get("IR-07")!.id}/`,
        depth: 3,
      },
    });
    const before = await prisma.division.count();
    const sync = await applyPacks(fixturePack());
    expect(sync.ok).toBe(false);
    expect(sync.failed[0]!.error).toMatch(
      /wd:Q12 would be "Shiraz" \(CITY\), which custom:shiraz holds/,
    );
    expect(await prisma.division.count()).toBe(before);
    expect(await prisma.division.findUniqueOrThrow({ where: { id: imported.id } })).toMatchObject({
      sourceKey: "custom:shiraz",
    });
  });

  /** A place a spreadsheet import made, keyed `custom:<key>`, under `parentId`. */
  async function imported(
    key: string,
    level: "CITY" | "NEIGHBOURHOOD",
    name: string,
    parentId: string,
  ) {
    const parent = await prisma.division.findUniqueOrThrow({ where: { id: parentId } });
    return prisma.division.create({
      data: {
        level,
        name,
        sourceKey: `custom:${key}`,
        parentId,
        path: `${parent.path}${parent.id}/`,
        depth: parent.depth + 1,
      },
    });
  }

  it("lists every place another source holds, not only the first, and writes nothing", async () => {
    const fars = tree.provinces.get("IR-07")!.id;
    const tehran = tree.provinces.get("IR-23")!.id;
    await imported("shiraz", "CITY", "Shiraz", fars);
    await imported("shemiran", "CITY", "Shemiran", tehran);
    const city = await imported("tehran", "CITY", "Tehran", tehran);
    // Under a place that is itself in conflict: still checked, still listed.
    await imported("tajrish", "NEIGHBOURHOOD", "Tajrish", city.id);
    const before = await prisma.division.count();
    const ledger = await prisma.referenceDataLedger.count();

    const sync = await applyPacks(fixturePack());
    expect(sync.ok).toBe(false);
    const cause = sync.failed[0]!.cause;
    expect(cause).toBeInstanceOf(PackConflicts);
    expect((cause as PackConflicts).conflicts).toEqual([
      { key: "wd:Q10", name: "Tehran", level: "CITY", heldBy: "custom:tehran" },
      { key: "wd:Q11", name: "Shemiran", level: "CITY", heldBy: "custom:shemiran" },
      { key: "wd:Q12", name: "Shiraz", level: "CITY", heldBy: "custom:shiraz" },
      { key: "wd:Q20", name: "Tajrish", level: "NEIGHBOURHOOD", heldBy: "custom:tajrish" },
    ]);
    expect(sync.failed[0]!.error).toMatch(/4 place\(s\)/);
    expect(await prisma.division.count()).toBe(before);
    expect(await prisma.referenceDataLedger.count()).toBe(ledger);
    expect(await prisma.division.count({ where: { packKey: "test-ir" } })).toBe(0);
  });

  it("with adopt, takes over an import's places: the pack's key, the operator's names, only what is missing filled", async () => {
    const tehran = tree.provinces.get("IR-23")!.id;
    const city = await imported("tehran", "CITY", "Tehran", tehran);
    await prisma.translation.create({
      data: {
        entityType: "division",
        entityId: city.id,
        field: "name",
        locale: "fa",
        value: "تهرانِ من",
      },
    });
    const shiraz = await imported("shiraz", "CITY", "Shiraz", tree.provinces.get("IR-07")!.id);

    const sync = await applyPacksWith({ adopt: true }, fixturePack());
    expect(sync.failed).toEqual([]);
    const report = sync.definitions[0]!;
    // Taken over, not made: the sync's "never ours to overwrite".
    expect(report.customised).toEqual(expect.arrayContaining(["wd:Q10", "wd:Q12"]));
    expect(report.created).not.toContain("wd:Q10");

    expect(await prisma.division.findUniqueOrThrow({ where: { id: city.id } })).toMatchObject({
      sourceKey: "wd:Q10",
      packKey: null,
    });
    // The operator's Persian name stays; the coordinates it lacked are the pack's.
    expect(await namesOf(city.id)).toEqual({ name: "Tehran", fa: "تهرانِ من" });
    const adopted = await prisma.division.findUniqueOrThrow({ where: { id: city.id } });
    expect(Number(adopted.latitude)).toBeCloseTo(35.6892);
    // A name it lacked is filled.
    expect(await namesOf(shiraz.id)).toEqual({ name: "Shiraz", fa: "شیراز" });
    // The pack's ledger says "not ours"; the import's says where its key went.
    const entries = await prisma.referenceDataLedger.findMany({
      where: { definition: packDefinitionKey(fixturePack()), rowKey: { in: ["wd:Q10", "wd:Q12"] } },
    });
    expect(entries.map((entry) => entry.hash)).toEqual([null, null]);
    const aliases = await prisma.referenceDataLedger.findMany({
      where: { definition: ADOPTED_LEDGER },
      orderBy: { rowKey: "asc" },
    });
    expect(aliases.map((entry) => [entry.rowKey, entry.hash])).toEqual([
      ["shiraz", "wd:Q12"],
      ["tehran", "wd:Q10"],
    ]);
    // The pack's own place under the adopted city is made under it.
    expect((await bySource("wd:Q20")).parentId).toBe(city.id);
  });

  it("never overwrites an adopted place on a later version, even one the pack's row matched", async () => {
    const shiraz = await imported("shiraz", "CITY", "Shiraz", tree.provinces.get("IR-07")!.id);
    expect((await applyPacksWith({ adopt: true }, fixturePack())).failed).toEqual([]);
    // Now exactly the pack's row (its Persian name was filled from it).
    expect(await namesOf(shiraz.id)).toEqual({ name: "Shiraz", fa: "شیراز" });
    const next = newer((rows) =>
      rows.map((row) =>
        row.key === "wd:Q12" ? { ...row, names: { en: "Shiraz City", fa: "شهر شیراز" } } : row,
      ),
    );
    // The same version again first: a sync that finds the place equal to the
    // pack's row must not take it back.
    await report(fixturePack());
    const upgraded = await report(next);
    expect(upgraded.defaultUpdated).not.toContain("wd:Q12");
    expect(await namesOf(shiraz.id)).toEqual({ name: "Shiraz", fa: "شیراز" });
  });

  it("an uninstall leaves a place it took over: the operator's, with its names", async () => {
    const tehran = tree.provinces.get("IR-23")!.id;
    const city = await imported("tehran", "CITY", "Tehran", tehran);
    expect((await applyPacksWith({ adopt: true }, fixturePack())).failed).toEqual([]);
    const plan = await removePack("test-ir", packDefinitionKey(fixturePack()));
    expect(plan.remove.map((row) => row.id)).not.toContain(city.id);
    expect(plan.retire).not.toContain(city.id);
    expect(await prisma.division.findUniqueOrThrow({ where: { id: city.id } })).toMatchObject({
      sourceKey: "wd:Q10",
      packKey: null,
      isActive: true,
    });
  });

  it("with adopt, still refuses a place another pack holds", async () => {
    const fars = await prisma.division.findUniqueOrThrow({
      where: { id: tree.provinces.get("IR-07")!.id },
    });
    await prisma.division.create({
      data: {
        level: "CITY",
        name: "Shiraz",
        sourceKey: "wd:Q999",
        packKey: "other-pack",
        parentId: fars.id,
        path: `${fars.path}${fars.id}/`,
        depth: fars.depth + 1,
      },
    });
    const sync = await applyPacksWith({ adopt: true }, fixturePack());
    expect(sync.ok).toBe(false);
    expect((sync.failed[0]!.cause as PackConflicts).conflicts).toEqual([
      { key: "wd:Q12", name: "Shiraz", level: "CITY", heldBy: "wd:Q999" },
    ]);
  });

  it("writes nothing when a row cannot be placed", async () => {
    // A pack of a country whose node the tree does not have: its first row has nowhere to go.
    const italy = fixturePack({
      key: "test-it",
      country: "IT",
      rows: [
        { key: "wd:Q50", level: "PROVINCE", parent: "country:IT", names: { en: "Lombardy" } },
        { key: "wd:Q51", level: "CITY", parent: "wd:Q50", names: { en: "Milan" } },
      ],
    });
    const sync = await applyPacks(italy);
    expect(sync.ok).toBe(false);
    expect(sync.failed[0]!.error).toMatch(/wd:Q50's parent country:IT is not in the tree/);
    expect(await prisma.division.count({ where: { packKey: "test-it" } })).toBe(0);
    expect(
      await prisma.referenceDataLedger.count({ where: { definition: "division-packs.test-it" } }),
    ).toBe(0);
  });

  it("creates a pack's province the tree lacks, rather than failing the pack", async () => {
    await prisma.division.delete({ where: { id: tree.provinces.get("IR-07")!.id } });
    await report(fixturePack());
    expect(await bySource("wd:Q2")).toMatchObject({ isoCode: "IR-07", packKey: "test-ir" });
    expect((await bySource("wd:Q12")).parentId).toBe((await bySource("wd:Q2")).id);
  });
});

describe("updating a division pack to a newer version", () => {
  beforeEach(async () => {
    await report(fixturePack());
  });

  it("an untouched place follows the new version; a place an operator renamed is kept", async () => {
    const shemiran = await bySource("wd:Q11");
    await prisma.division.update({ where: { id: shemiran.id }, data: { name: "Shemiranat" } });
    const update = await report(
      newer((rows) =>
        rows.map((row) =>
          row.key === "wd:Q12" || row.key === "wd:Q11"
            ? { ...row, names: { ...row.names, en: `${row.names.en} City` } }
            : row,
        ),
      ),
    );
    expect(update.defaultUpdated).toEqual(["wd:Q12"]);
    expect(update.customised).toEqual(["wd:Q11"]);
    expect((await bySource("wd:Q12")).name).toBe("Shiraz City");
    expect((await bySource("wd:Q11")).name).toBe("Shemiranat");
  });

  it("an operator's own Persian name is kept; an untouched one follows", async () => {
    const tehran = await bySource("wd:Q10");
    await prisma.translation.updateMany({
      where: { entityType: "division", entityId: tehran.id, locale: "fa" },
      data: { value: "تهران بزرگ" },
    });
    await report(
      newer((rows) =>
        rows.map((row) => ({ ...row, names: { ...row.names, fa: `${row.names.fa} نو` } })),
      ),
    );
    expect((await namesOf(tehran.id)).fa).toBe("تهران بزرگ");
    expect((await namesOf((await bySource("wd:Q12")).id)).fa).toBe("شیراز نو");
    expect((await namesOf(tree.provinces.get("IR-07")!.id)).fa).toBe("فارس نو");
  });

  it("a place an operator deleted stays deleted", async () => {
    await prisma.translation.deleteMany({ where: { entityId: (await bySource("wd:Q12")).id } });
    await prisma.division.delete({ where: { sourceKey: "wd:Q12" } });
    const update = await report(newer((rows) => rows));
    expect(update.deletedByOperator).toEqual(["wd:Q12"]);
    expect(await prisma.division.count({ where: { sourceKey: "wd:Q12" } })).toBe(0);
  });

  it("a place the new version moves takes the places below it along", async () => {
    // Tehran city, with Tajrish under it, moves to Fars in the new version.
    await report(
      newer((rows) =>
        rows.map((row) => (row.key === "wd:Q10" ? { ...row, parent: "wd:Q2" } : row)),
      ),
    );
    const fars = tree.provinces.get("IR-07")!;
    const city = await bySource("wd:Q10");
    expect(city).toMatchObject({
      parentId: fars.id,
      path: `/${tree.asia.id}/${tree.iran.id}/${fars.id}/`,
      depth: 3,
    });
    expect(await bySource("wd:Q20")).toMatchObject({ path: `${city.path}${city.id}/`, depth: 4 });
  });

  it("a place the new version no longer lists is left where it is", async () => {
    const update = await report(newer((rows) => rows.filter((row) => row.key !== "wd:Q11")));
    expect(update.rows).toBe(5);
    expect(await bySource("wd:Q11")).toMatchObject({ isActive: true, packKey: "test-ir" });
  });
});

describe("uninstalling a division pack", () => {
  beforeEach(async () => {
    await report(fixturePack());
    await prisma.divisionPackInstall.create({
      data: { key: "test-ir", version: "2027.1.1", status: "INSTALLED" },
    });
  });

  it("deletes the places nothing needs, and leaves the kernel's provinces", async () => {
    const plan = await removePack("test-ir", packDefinitionKey({ key: "test-ir" }));
    expect(plan.remove).toHaveLength(4);
    expect(plan.retire).toEqual([]);
    expect(await prisma.division.count({ where: { packKey: "test-ir" } })).toBe(0);
    expect(await prisma.division.count({ where: { level: "PROVINCE" } })).toBe(2);
    expect(await prisma.divisionPackInstall.count()).toBe(0);
    // The ledger forgets the pack, so installing it again creates its places again.
    expect(
      await prisma.referenceDataLedger.count({ where: { definition: "division-packs.test-ir" } }),
    ).toBe(0);
    const again = await report(fixturePack());
    expect(again.created).toHaveLength(4);
    expect(again.deletedByOperator).toEqual([]);
  });

  it("retires a place an address names, with the pack's places above it, and deletes the rest", async () => {
    const tajrish = await bySource("wd:Q20");
    const user = await prisma.user.create({ data: { email: "someone@example.com" } });
    await prisma.address.create({
      data: {
        userId: user.id,
        firstName: "A",
        lastName: "B",
        address1: "1 Street",
        city: "Tehran",
        zip: "11111",
        countryCode: "IR",
        divisionId: tajrish.id,
      },
    });
    const preview = await planPackRemoval("test-ir");
    expect(preview.because).toMatchObject({ address: 1 });
    await removePack("test-ir", packDefinitionKey({ key: "test-ir" }));
    expect(await bySource("wd:Q20")).toMatchObject({ isActive: false });
    expect(await bySource("wd:Q10")).toMatchObject({ isActive: false });
    expect(
      await prisma.division.count({ where: { sourceKey: { in: ["wd:Q11", "wd:Q12"] } } }),
    ).toBe(0);
  });

  it("retires a pack city an operator added a place under", async () => {
    const shiraz = await bySource("wd:Q12");
    await prisma.division.create({
      data: {
        level: "NEIGHBOURHOOD",
        name: "Eram",
        parentId: shiraz.id,
        path: `${shiraz.path}${shiraz.id}/`,
        depth: 4,
      },
    });
    const plan = await planPackRemoval("test-ir");
    expect(plan.because.placeBelow).toBe(1);
    expect(plan.retire).toEqual([shiraz.id]);
    await removePack("test-ir", packDefinitionKey({ key: "test-ir" }));
    expect(await prisma.division.count({ where: { name: "Eram" } })).toBe(1);
  });

  it("retires a place a shipping zone lists", async () => {
    const shemiran = await bySource("wd:Q11");
    await prisma.$executeRaw`
      INSERT INTO "shipping_zones" ("id", "name", "division_ids", "updated_at")
      VALUES ('zone-north', 'North', ${[shemiran.id]}::text[], now())
    `;
    const plan = await planPackRemoval("test-ir");
    expect(plan.because.shippingZone).toBe(1);
    expect(plan.retire).toEqual([shemiran.id]);
  });
});
