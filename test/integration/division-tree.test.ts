import { beforeEach, describe, expect, it } from "vitest";

/**
 * Moving a subtree, against a real database (M54 T54.3 AC 5, AC 7).
 *
 * The unit tests prove the arithmetic. What only a database can show is that a
 * move writes EVERY descendant in ONE transaction — and the assertion that
 * matters is over the descendants, not the moved node. A rewrite that fixed the
 * moved node's path and left its children behind passes any test that reads the
 * root of the move, and leaves rows whose path names an ancestor that no longer
 * contains them: every prefix read downstream is then wrong, with no error
 * anywhere.
 */
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { createDivision, findDescendants, reparentDivision, deleteDivision, countChildren } =
  await import("../../src/repositories/geo/division.repository.js");

beforeEach(async () => {
  await resetDatabase();
});

/** Continent → country → province → city → neighbourhood, so a move has real depth to shift. */
async function ladder() {
  const continent = await createDivision({ name: "Asia", level: "CONTINENT" }, null);
  const country = await createDivision({ name: "Iran", level: "COUNTRY" }, continent);
  const province = await createDivision({ name: "Tehran", level: "PROVINCE" }, country);
  const city = await createDivision({ name: "Tehran City", level: "CITY" }, province);
  const hood = await createDivision({ name: "Yousef Abad", level: "NEIGHBOURHOOD" }, city);
  return { continent, country, province, city, hood };
}

describe("the division tree, against a database (M54 T54.3)", () => {
  it("derives path and depth from the parent at every level", async () => {
    const { continent, country, province, city, hood } = await ladder();

    expect([continent.path, continent.depth]).toEqual(["/", 0]);
    expect([country.path, country.depth]).toEqual([`/${continent.id}/`, 1]);
    expect([province.path, province.depth]).toEqual([`/${continent.id}/${country.id}/`, 2]);
    expect(city.depth).toBe(3);
    expect(hood.depth).toBe(4);
    // The own id is excluded from the path — the convention every prefix read
    // depends on.
    expect(hood.path).toBe(`/${continent.id}/${country.id}/${province.id}/${city.id}/`);
  });

  it("reads a whole subtree with one prefix scan, at any depth", async () => {
    const { continent, country, province, city, hood } = await ladder();
    const under = await findDescendants(continent);
    expect(under.map((d) => d.id).sort()).toEqual(
      [country.id, province.id, city.id, hood.id].sort(),
    );
    // And the node itself is NOT in its own subtree.
    expect(under.map((d) => d.id)).not.toContain(continent.id);
  });

  // --- AC 5: the whole subtree moves, in one transaction -------------------

  it("AC5 — moving a three-level subtree rebuilds EVERY descendant's path and depth", async () => {
    const { continent, country, province, city, hood } = await ladder();
    // A second country to move the province into. The province carries a city
    // and a neighbourhood with it — three levels in flight.
    const other = await createDivision({ name: "Turkey", level: "COUNTRY" }, continent);

    await reparentDivision(province, other);

    const [movedProvince, movedCity, movedHood, untouchedCountry] = await Promise.all([
      prisma.division.findUniqueOrThrow({ where: { id: province.id } }),
      prisma.division.findUniqueOrThrow({ where: { id: city.id } }),
      prisma.division.findUniqueOrThrow({ where: { id: hood.id } }),
      prisma.division.findUniqueOrThrow({ where: { id: country.id } }),
    ]);

    expect(movedProvince.parentId).toBe(other.id);
    expect(movedProvince.path).toBe(`/${continent.id}/${other.id}/`);
    expect(movedProvince.depth).toBe(2);

    // The descendants are the assertion that matters. Their depth is unchanged
    // here only because the move was sideways — their PATHS are not.
    expect(movedCity.path).toBe(`/${continent.id}/${other.id}/${province.id}/`);
    expect(movedCity.depth).toBe(3);
    expect(movedHood.path).toBe(`/${continent.id}/${other.id}/${province.id}/${city.id}/`);
    expect(movedHood.depth).toBe(4);

    // And nothing outside the subtree moved.
    expect(untouchedCountry.path).toBe(`/${continent.id}/`);
    expect(untouchedCountry.depth).toBe(1);
  });

  it("AC5 — moving a subtree UP shifts every descendant's depth by the same delta", async () => {
    const { country, province, city, hood } = await ladder();
    // Province was at depth 2; promoting it to a root is a delta of −2, and
    // every row under it must come with it.
    await reparentDivision(province, null);

    const rows = await prisma.division.findMany({
      where: { id: { in: [province.id, city.id, hood.id] } },
      orderBy: { depth: "asc" },
    });
    expect(rows.map((r) => r.depth)).toEqual([0, 1, 2]);
    expect(rows.map((r) => r.path)).toEqual([
      "/",
      `/${province.id}/`,
      `/${province.id}/${city.id}/`,
    ]);

    // The old parent is untouched and simply has one fewer child.
    expect(await countChildren(country.id)).toBe(0);
  });

  it("AC5 — a subtree read after the move finds the rows under their NEW ancestor", async () => {
    // The consequence of getting the descendant rewrite wrong, stated as a
    // read rather than as a column comparison: this is what breaks in the
    // product when the paths are half-updated.
    const { continent, province, city, hood } = await ladder();
    const other = await createDivision({ name: "Turkey", level: "COUNTRY" }, continent);

    await reparentDivision(province, other);

    const under = await findDescendants(
      await prisma.division.findUniqueOrThrow({ where: { id: other.id } }),
    );
    expect(under.map((d) => d.id).sort()).toEqual([province.id, city.id, hood.id].sort());
  });

  // --- AC 7: the delete behaviour, declared and enforced -------------------

  it("AC7 — refuses to delete a division that still contains others", async () => {
    const { province, city } = await ladder();
    await expect(deleteDivision(province.id)).rejects.toThrow();
    // Both survive: the refusal is total, not partial.
    expect(await prisma.division.count({ where: { id: { in: [province.id, city.id] } } })).toBe(2);
  });

  it("AC7 — deletes a leaf, and its former parent survives", async () => {
    const { city, hood } = await ladder();
    await deleteDivision(hood.id);
    expect(await prisma.division.findUnique({ where: { id: hood.id } })).toBeNull();
    expect(await prisma.division.findUnique({ where: { id: city.id } })).not.toBeNull();
  });

  it("AC7 — a subtree can be removed deliberately, leaf-first", async () => {
    // The declared behaviour is not "you can never remove a region": it is that
    // removing one is a decision an operator makes node by node, rather than a
    // consequence of deleting the thing above it.
    const { province, city, hood } = await ladder();
    await deleteDivision(hood.id);
    await deleteDivision(city.id);
    await expect(deleteDivision(province.id)).resolves.toBeDefined();
  });
});
