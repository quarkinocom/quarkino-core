import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { syncReference } from "../helpers/reference.js";
import { applyReferenceData } from "../../src/data/reference/apply.js";
import { DEFAULT_REFERENCE_CONTEXT } from "../../src/data/reference/define.js";
import {
  continentNames,
  countries,
  divisions,
} from "../../src/services/reference/reference-data.js";
import { EU_CODES, GEO } from "../../src/services/reference/geo-source.js";

/**
 * Installing the tree, and where the data came from (M54 T54.9, #554 + #711).
 * The seed wrote it until M71; the `reference.countries` and
 * `reference.divisions` reference data write it since T71.3, and this file
 * moved onto them in T71.11 with every case it had.
 *
 * ## The two things this file is really guarding
 *
 * **The EU member set.** `Country.isEu` drives VAT treatment and the
 * EU-free-shipping rule, both binding client rules, and a wrong value changes
 * what a customer is charged in the direction nobody notices until a tax
 * return. The extract carries a `continent` field and the tempting move is to
 * compute membership from it — so this asserts the 27 explicitly, and asserts
 * the three European non-members that make the shortcut wrong.
 *
 * **The re-run policy.** A hand edit is PRESERVED: a province's name and parent
 * are the operator's, and a sync never undoes either. Silently discarding an
 * operator's correction on the next deploy is the failure AC 4 names, and it is
 * silent by construction — nobody diffs a gazetteer.
 */

beforeEach(resetDatabase);

/** The countries, then the tree, as an install writes them. */
async function install() {
  await syncReference(countries, divisions);
}

describe("the installed division tree (M54 T54.9)", () => {
  // --- AC 2: provenance ----------------------------------------------------

  it("AC2 — the extract records its source, its licence and the date it was taken", () => {
    const { provenance } = GEO;
    expect(provenance.retrieved).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(provenance.sources.length).toBeGreaterThan(0);
    for (const source of provenance.sources) {
      expect(source.name).toBeTruthy();
      expect(source.version).toMatch(/^\d+\.\d+\.\d+/);
      expect(source.url).toMatch(/^https:\/\//);
      // A REAL licence, never "public data" (the definition of done says so in
      // those words). MIT here, and the licence file is named so the claim can
      // be checked against the package rather than against this line.
      expect(source.license).toBe("MIT");
      expect(source.licenseFile).toMatch(/^node_modules\//);
    }
  });

  it("AC7 — the GPL-3.0 dependency is gone from package.json entirely (#711)", () => {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    // Not moved to devDependencies — GONE. The owner's answer to #711 was
    // option 3: source from an explicitly permissive dataset and drop it.
    expect(Object.keys(pkg.dependencies ?? {})).not.toContain("country-state-city");
    expect(Object.keys(pkg.devDependencies ?? {})).not.toContain("country-state-city");
    // And the generators that produced the vendored extract are DEV-only, so a
    // production image installs neither and a client receives a data file
    // rather than a library.
    for (const generator of ["countries-list", "country-region-data"]) {
      expect(Object.keys(pkg.devDependencies ?? {})).toContain(generator);
      expect(Object.keys(pkg.dependencies ?? {})).not.toContain(generator);
    }
  });

  it("AC7 — nothing imports the retired dataset any more", () => {
    for (const file of [
      "src/services/reference/geo-source.ts",
      "src/services/reference/reference-data.ts",
    ]) {
      const source = readFileSync(join(process.cwd(), file), "utf8");
      expect(source).not.toMatch(/from ["']country-state-city["']/);
    }
  });

  // --- 🔴 the EU member set, explicitly ------------------------------------

  it("🔴 installs exactly the 27 EU members, named one by one and never inferred", async () => {
    await install();

    const eu = (
      await prisma.country.findMany({ where: { isEu: true }, select: { code: true } })
    ).map((c) => c.code);
    expect(eu.sort()).toEqual([...EU_CODES].sort());
    expect(eu).toHaveLength(27);
  });

  it("🔴 Europe is not the European Union — CH, NO and GB are installed and are NOT members", async () => {
    await install();

    // The assertion that makes the shortcut impossible to reintroduce. All
    // three are on the European continent in the extract, and giving them
    // EU-free shipping and intra-union VAT is the exact cost of computing
    // membership from a continent field.
    for (const code of ["CH", "NO", "GB"]) {
      const country = await prisma.country.findUniqueOrThrow({ where: { code } });
      expect(country.region).toBe("Europe");
      expect(country.isEu, `${code} must not be an EU member`).toBe(false);
    }
    const italy = await prisma.country.findUniqueOrThrow({ where: { code: "IT" } });
    expect(italy.isEu).toBe(true);
  });

  // --- AC 1: what is installed, and what is not -------------------------------

  it("AC1 — continents and countries are complete; provinces cover the shipping footprint", async () => {
    await install();

    expect(await prisma.division.count({ where: { level: "CONTINENT" } })).toBe(
      GEO.continents.length,
    );
    expect(await prisma.division.count({ where: { level: "COUNTRY" } })).toBeGreaterThanOrEqual(
      240,
    );

    // D54.6: seeded by shipping footprint, not by completeness. Italy is in it
    // and has its twenty regions; a country outside it has none, and gaining
    // them is an operator action through T54.4.
    const italy = await prisma.division.findFirstOrThrow({
      where: { level: "COUNTRY", countryCode: "IT" },
    });
    const regions = await prisma.division.findMany({
      where: { level: "PROVINCE", parentId: italy.id },
    });
    expect(regions.length).toBe(20);
    expect(regions.map((r) => r.isoCode)).toContain("IT-62");

    const outside = GEO.countries.find(
      (c) => !GEO.provenance.subdivisionFootprint.includes(c.code),
    )!;
    const node = await prisma.division.findFirstOrThrow({
      where: { level: "COUNTRY", countryCode: outside.code },
    });
    expect(await prisma.division.count({ where: { parentId: node.id } })).toBe(0);
  });

  it("AC1 — a country hangs under its continent, and the COUNTRY row is the one that names it", async () => {
    await install();

    const iran = await prisma.division.findFirstOrThrow({
      where: { level: "COUNTRY", countryCode: "IR" },
    });
    const asia = await prisma.division.findUniqueOrThrow({ where: { id: iran.parentId! } });
    expect([asia.level, asia.name]).toEqual(["CONTINENT", "Asia"]);

    // D54.2's split, enforced by a foreign key: only the COUNTRY row carries a
    // country code. A province carrying one would make the tree a second place
    // that knows which country a place is in.
    const province = await prisma.division.findFirstOrThrow({
      where: { level: "PROVINCE", parentId: iran.id },
    });
    expect(province.countryCode).toBeNull();
    expect(province.isoCode).toMatch(/^IR-/);
  });

  // --- AC 5: the derived columns, checked by WALKING ------------------------

  it("AC5 — every ancestor in a sampled branch's path is real, walked rather than trusted", async () => {
    await install();

    const sample = await prisma.division.findMany({ where: { level: "PROVINCE" }, take: 25 });
    expect(sample.length).toBe(25);

    for (const node of sample) {
      // Walk the PARENTS to the root and rebuild the path from them, then
      // compare. Reading `path` and asserting it looks right would be asking
      // the loader whether the loader was correct.
      const chain: string[] = [];
      let cursor: { id: string; parentId: string | null } | null = node;
      while (cursor?.parentId) {
        chain.unshift(cursor.parentId);
        cursor = await prisma.division.findUnique({
          where: { id: cursor.parentId },
          select: { id: true, parentId: true },
        });
      }
      expect(node.path).toBe(`/${chain.join("/")}/`);
      expect(node.depth).toBe(chain.length);
      // And the root of every chain really is a root.
      const root = await prisma.division.findUniqueOrThrow({ where: { id: chain[0]! } });
      expect([root.parentId, root.path, root.depth]).toEqual([null, "/", 0]);
    }
  });

  // --- AC 6: coordinates present or absent, the row exists either way ------

  it("AC6 — a source with no coordinates still produces the row", async () => {
    await install();
    // This extract carries no coordinates at all, so every seeded row is the
    // null case — which is exactly T54.2 AC 4's requirement that a nullable
    // coordinate must not make a place unseedable.
    const withoutCoordinates = await prisma.division.count({ where: { latitude: null } });
    const total = await prisma.division.count();
    expect(withoutCoordinates).toBe(total);
    expect(total).toBeGreaterThan(1000);
  });

  // --- AC 3 + AC 4: running it again ---------------------------------------

  it("AC3 — installing twice writes nothing the second time", async () => {
    await install();
    const before = await prisma.division.count();
    const countriesBefore = await prisma.country.count();

    await install();

    expect(await prisma.division.count()).toBe(before);
    expect(await prisma.country.count()).toBe(countriesBefore);
    // No orphans either: every non-root names a parent that exists.
    const roots = await prisma.division.count({ where: { parentId: null } });
    expect(roots).toBe(GEO.continents.length);
  });

  // --- #1136: what writing the tree costs -----------------------------------
  //
  // 🔴 The seed once made two round trips per row, about 3 000 on a first run.
  // That is 0.7 s against a local database and 10 s on the CI runner, where AC3
  // and AC4 above timed out on `main`. The latency that exposes it is absent
  // here, so the NUMBER of statements is the assertion. Every model operation
  // is counted, not a chosen few, so a per-row query of any kind fails.

  /** Apply the tree and count every model operation it issues, and the writes among them. */
  async function statementsOfSync(): Promise<{ all: number; writes: number }> {
    const counted = { all: 0, writes: 0 };
    const counting = prisma.$extends({
      query: {
        $allModels: {
          async $allOperations({ operation, args, query }) {
            counted.all++;
            if (!/^(find|count|aggregate|groupBy)/.test(operation)) counted.writes++;
            return query(args);
          },
        },
      },
    });
    // The install's inputs given, so what is counted is the tree's own cost:
    // the sync reads them once per call, whatever it applies.
    const report = await applyReferenceData(counting as unknown as typeof prisma, [divisions], {
      context: DEFAULT_REFERENCE_CONTEXT,
    });
    expect(report.ok).toBe(true);
    return counted;
  }

  it("🔴 a re-sync of an unchanged tree is two reads and no writes (#1136)", async () => {
    await install();
    // Two reads since M71 T71.3: the tree, and the sync's ledger for it.
    expect(await statementsOfSync()).toEqual({ all: 2, writes: 0 });
  });

  it("a first sync writes each level in batches, not row by row (#1136)", async () => {
    await syncReference(countries);
    // The tree and the ledger read, the tree read again to place parents, then
    // one insert per level per thousand rows (the store's batch), and one
    // statement for every ledger entry.
    const batches = (rows: number) => Math.ceil(rows / 1000);
    const subdivisions = GEO.countries.reduce((total, c) => total + c.subdivisions.length, 0);
    const inserts =
      batches(GEO.continents.length) + batches(GEO.countries.length) + batches(subdivisions);
    expect(await statementsOfSync()).toEqual({ all: 3 + inserts + 1, writes: inserts + 1 });
    expect(3 + inserts + 1).toBeLessThan(12);
  });

  it("AC4 — a hand edit SURVIVES a re-sync, which is the declared policy", async () => {
    await install();
    const italy = await prisma.division.findFirstOrThrow({
      where: { level: "COUNTRY", countryCode: "IT" },
    });
    const lazio = await prisma.division.findFirstOrThrow({
      where: { level: "PROVINCE", parentId: italy.id, isoCode: "IT-62" },
    });

    // An operator renames a region to the form their customers use and adds the
    // coordinates the source did not have — the ordinary reason this tree is
    // editable at all.
    await prisma.division.update({
      where: { id: lazio.id },
      data: { name: "Lazio (Roma)", latitude: 41.9028, longitude: 12.4964 },
    });

    await install();

    const after = await prisma.division.findUniqueOrThrow({ where: { id: lazio.id } });
    expect(after.name).toBe("Lazio (Roma)");
    expect(Number(after.latitude)).toBeCloseTo(41.9028, 4);
  });

  it("AC4 — the cost of that policy is stated: a renamed row is recognised by its code", async () => {
    // The seed's identity was `(parentId, level, name)`, so a RENAME made the
    // row unrecognisable and the source's version came back beside it: the
    // cost this case pinned for M54. The sync keys a division by its CODE
    // (M71 T71.3), so the renamed row is recognised and the cost is gone —
    // pinned the same way, so nobody has to guess which rule holds.
    await install();
    const italy = await prisma.division.findFirstOrThrow({
      where: { level: "COUNTRY", countryCode: "IT" },
    });
    const lazio = await prisma.division.findFirstOrThrow({
      where: { level: "PROVINCE", parentId: italy.id, isoCode: "IT-62" },
    });
    await prisma.division.update({ where: { id: lazio.id }, data: { name: "Lazio (Roma)" } });

    await install();

    const under = await prisma.division.findMany({
      where: { level: "PROVINCE", parentId: italy.id, isoCode: "IT-62" },
    });
    expect(under.map((d) => d.name)).toEqual(["Lazio (Roma)"]);
  });
});

describe("the continents' names in both languages", () => {
  const names = async (locale: string) => {
    const rows = await prisma.division.findMany({ where: { level: "CONTINENT" } });
    const written = await prisma.translation.findMany({
      where: { entityType: "division", field: "name", locale },
    });
    return Object.fromEntries(
      rows.map((row) => [row.name, written.find((one) => one.entityId === row.id)?.value]),
    );
  };

  it("🔴 every continent of the extract has a Persian and an English one", async () => {
    await install();
    await syncReference(continentNames);
    const fa = await names("fa");
    expect(Object.keys(fa).sort()).toEqual(GEO.continents.map(({ name }) => name).sort());
    for (const [name, value] of Object.entries(fa)) {
      expect(value, name).toMatch(/^[\u0600-\u06FF ]+$/);
    }
    expect(fa.Europe).toBe("اروپا");
    const en = await names("en");
    for (const [name, value] of Object.entries(en)) expect(value).toBe(name);
  });

  it("an instance that has the tree gets them on its next sync, and an operator's own word stays", async () => {
    await install();
    const asia = await prisma.division.findFirstOrThrow({ where: { name: "Asia" } });
    const own = { entityType: "division", entityId: asia.id, field: "name", locale: "fa" };
    await prisma.translation.create({ data: { ...own, value: "آسیای ما" } });
    // Renamed by an operator: it is no continent of the extract any more, and is left alone.
    await prisma.division.updateMany({ where: { name: "Europe" }, data: { name: "Old World" } });

    await syncReference(continentNames);
    await syncReference(continentNames);
    const fa = await names("fa");
    expect(fa).toMatchObject({ Asia: "آسیای ما", Africa: "آفریقا" });
    expect(fa["Old World"]).toBeUndefined();
  });
});
