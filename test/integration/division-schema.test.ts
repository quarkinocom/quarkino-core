import { beforeEach, describe, expect, it } from "vitest";

/**
 * What the `divisions` table itself guarantees (M54 T54.2).
 *
 * The value of this task is almost entirely in its constraints, so the tests
 * are almost entirely about them — and every one of them writes with **raw
 * SQL**, deliberately bypassing Prisma and every service. That is the whole
 * point of AC 5: a coordinate range checked in a Zod schema is checked for the
 * writers that go through that schema, and this table has three (the seed, the
 * admin endpoints, and whatever imports a gazetteer next). A test that went
 * through the service would prove the service, not the table.
 */
const { prisma, resetDatabase } = await import("../helpers/db.js");

beforeEach(async () => {
  await resetDatabase();
});

/** Insert a division with raw SQL — no Prisma validation, no service. */
function rawInsert(fields: {
  id: string;
  level: string;
  name: string;
  latitude?: number | null;
  longitude?: number | null;
  parentId?: string | null;
  countryCode?: string | null;
}) {
  return prisma.$executeRaw`
    INSERT INTO "divisions" ("id", "parent_id", "level", "name", "latitude", "longitude", "country_code", "updated_at")
    VALUES (
      ${fields.id},
      ${fields.parentId ?? null},
      ${fields.level}::"division_level",
      ${fields.name},
      ${fields.latitude ?? null},
      ${fields.longitude ?? null},
      ${fields.countryCode ?? null},
      NOW()
    )
  `;
}

describe("the divisions table (M54 T54.2)", () => {
  // --- AC 5: the coordinate ranges live in the DATABASE ---------------------

  it("AC5 — refuses a latitude outside −90..90, in the database", async () => {
    await expect(
      rawInsert({ id: "d1", level: "CITY", name: "Nowhere", latitude: 91 }),
    ).rejects.toThrow(/divisions_latitude_range/);
    await expect(
      rawInsert({ id: "d2", level: "CITY", name: "Nowhere", latitude: -90.000001 }),
    ).rejects.toThrow(/divisions_latitude_range/);
  });

  it("AC5 — refuses a longitude outside −180..180, in the database", async () => {
    await expect(
      rawInsert({ id: "d3", level: "CITY", name: "Nowhere", longitude: 180.5 }),
    ).rejects.toThrow(/divisions_longitude_range/);
  });

  it("AC5 — accepts the exact bounds, so the check is not off by one", async () => {
    // A range check written with `<` instead of `<=` refuses the South Pole and
    // the antimeridian, and nobody would find that with a test using 45.
    await expect(
      rawInsert({ id: "d4", level: "CITY", name: "Pole", latitude: -90, longitude: -180 }),
    ).resolves.toBeDefined();
    await expect(
      rawInsert({ id: "d5", level: "CITY", name: "Antimeridian", latitude: 90, longitude: 180 }),
    ).resolves.toBeDefined();
  });

  // --- AC 4: coordinates are optional --------------------------------------

  it("AC4 — a division with no coordinates is created", async () => {
    // Most rows below province will have none on the day they are made, and a
    // NOT NULL here would make the seed impossible.
    await expect(
      rawInsert({ id: "d6", level: "NEIGHBOURHOOD", name: "Yousef Abad" }),
    ).resolves.toBeDefined();
    const row = await prisma.division.findUniqueOrThrow({ where: { id: "d6" } });
    expect(row.latitude).toBeNull();
    expect(row.longitude).toBeNull();
  });

  // --- AC 3: the split from Country is a foreign key, not a convention -----

  it("AC3 — a COUNTRY division references the Country row that owns its customs attributes", async () => {
    await prisma.country.create({ data: { code: "IT", name: "Italy", isEu: true } });
    await rawInsert({ id: "c-it", level: "COUNTRY", name: "Italy", countryCode: "IT" });

    const row = await prisma.division.findUniqueOrThrow({
      where: { id: "c-it" },
      include: { country: true },
    });
    // D54.2: the tree owns places, `Country` owns `isEu` — which drives VAT
    // treatment and EU-free shipping. One source per fact.
    expect(row.country!.isEu).toBe(true);
  });

  it("AC3 — a country code the reference table does not have is refused", async () => {
    await expect(
      rawInsert({ id: "c-xx", level: "COUNTRY", name: "Atlantis", countryCode: "XX" }),
    ).rejects.toThrow(/divisions_country_code_fkey/);
  });

  // --- AC 10 / T54.3 AC 7: the delete behaviour is DECLARED ----------------

  it("refuses to delete a division that still has children (declared: Restrict)", async () => {
    await rawInsert({ id: "p1", level: "COUNTRY", name: "Iran" });
    await rawInsert({ id: "p2", level: "PROVINCE", name: "Tehran", parentId: "p1" });

    // Deliberately NOT Cascade. Deleting "Iran" must not silently take every
    // province, city and neighbourhood under it — and, through the address
    // link's SetNull, quietly unlink every address in the country.
    await expect(prisma.division.delete({ where: { id: "p1" } })).rejects.toThrow();
    expect(await prisma.division.count()).toBe(2);
  });

  it("deletes a leaf without complaint", async () => {
    await rawInsert({ id: "l1", level: "CITY", name: "Isfahan" });
    await expect(prisma.division.delete({ where: { id: "l1" } })).resolves.toBeDefined();
  });

  // --- AC 1 / AC 2: the columns, and what the level means ------------------

  it("AC1 — carries the tree columns, defaulted for a root", async () => {
    await rawInsert({ id: "r1", level: "CONTINENT", name: "Europe" });
    const row = await prisma.division.findUniqueOrThrow({ where: { id: "r1" } });
    expect(row.path).toBe("/");
    expect(row.depth).toBe(0);
    expect(row.parentId).toBeNull();
    expect(row.isoCode).toBeNull();
    expect(row.sortOrder).toBe(0);
  });

  it("AC2 — every one of the six levels is storable, including the three the seed never writes", async () => {
    // The enum declares the whole ladder because extending it is cheap and
    // seeding a tier is what costs (D54.6). If a level were missing, an
    // operator could not create the node the panel is supposed to let them add.
    const levels = ["CONTINENT", "COUNTRY", "PROVINCE", "CITY", "TOWN", "NEIGHBOURHOOD"] as const;
    for (const [i, level] of levels.entries()) {
      await rawInsert({ id: `lv${i}`, level, name: `${level} place` });
    }
    expect(await prisma.division.count()).toBe(levels.length);
  });

  // --- the uniqueness, and the edge it deliberately does not bind ----------

  it("refuses two same-named siblings at the same level", async () => {
    await rawInsert({ id: "u1", level: "COUNTRY", name: "Iran" });
    await rawInsert({ id: "u2", level: "PROVINCE", name: "Tehran", parentId: "u1" });
    await expect(
      rawInsert({ id: "u3", level: "PROVINCE", name: "Tehran", parentId: "u1" }),
    ).rejects.toThrow(/divisions_parent_id_level_name_key/);
  });

  it("allows the same name under DIFFERENT parents — the Springfield case", async () => {
    await rawInsert({ id: "s1", level: "COUNTRY", name: "Country A" });
    await rawInsert({ id: "s2", level: "COUNTRY", name: "Country B" });
    await rawInsert({ id: "s3", level: "CITY", name: "Springfield", parentId: "s1" });
    await expect(
      rawInsert({ id: "s4", level: "CITY", name: "Springfield", parentId: "s2" }),
    ).resolves.toBeDefined();
  });
});
