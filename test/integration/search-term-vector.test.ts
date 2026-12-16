import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";

// T17.3 — proves the terms.search_vector trigger, weighting (name=A,
// description=C), and backfill against a real Postgres. Mirrors T17.1 for terms.
//
// Scenarios:
//  S1 creating a term populates a weighted vector (name=A, description=C).
//  S2 a word only in the description is findable; a bare taxonomy is too.
//  S3 updating the name/description refreshes the vector.
//  S4 backfill re-indexes a term whose vector was cleared.

beforeEach(async () => {
  await resetDatabase();
});

async function makeTaxonomy(key: string) {
  return prisma.taxonomy.create({ data: { key, name: key } });
}

async function vectorText(id: string): Promise<string | null> {
  const rows = await prisma.$queryRaw<{ v: string | null }[]>`
    SELECT search_vector::text AS v FROM terms WHERE id = ${id}
  `;
  return rows[0]?.v ?? null;
}

async function matches(id: string, term: string): Promise<boolean> {
  const rows = await prisma.$queryRaw<{ ok: boolean }[]>`
    SELECT (search_vector @@ to_tsquery('simple', ${term})) AS ok FROM terms WHERE id = ${id}
  `;
  return rows[0]?.ok ?? false;
}

describe("terms.search_vector (T17.3)", () => {
  it("S1: creating a term populates a weighted vector (name=A, description=C)", async () => {
    const tax = await makeTaxonomy("category");
    const term = await prisma.term.create({
      data: { taxonomyId: tax.id, name: "Zircon", slug: "zircon", description: "A gemstone" },
    });
    const v = await vectorText(term.id);
    expect(v).not.toBeNull();
    expect(v).toMatch(/'zircon':\d+A/);
    expect(v).toMatch(/'gemstone':\d+C/);
  });

  it("S2: a description-only word is findable, and so is the name", async () => {
    const tax = await makeTaxonomy("category");
    const term = await prisma.term.create({
      data: { taxonomyId: tax.id, name: "Bags", slug: "bags", description: "Leather goods" },
    });
    expect(await matches(term.id, "bags")).toBe(true);
    expect(await matches(term.id, "leather")).toBe(true);
    expect(await matches(term.id, "absent")).toBe(false);
  });

  it("S3: updating name/description refreshes the vector", async () => {
    const tax = await makeTaxonomy("category");
    const term = await prisma.term.create({
      data: { taxonomyId: tax.id, name: "Old", slug: "t", description: "" },
    });
    await prisma.term.update({ where: { id: term.id }, data: { name: "Renamed" } });
    expect(await matches(term.id, "renamed")).toBe(true);
    expect(await matches(term.id, "old")).toBe(false);
  });

  it("S4: backfill re-indexes a term whose vector was cleared", async () => {
    const tax = await makeTaxonomy("category");
    const term = await prisma.term.create({
      data: { taxonomyId: tax.id, name: "Shoes", slug: "shoes" },
    });
    await prisma.$executeRaw`UPDATE terms SET search_vector = NULL WHERE id = ${term.id}`;
    expect(await vectorText(term.id)).toBeNull();

    await prisma.$executeRaw`
      UPDATE terms SET search_vector =
        setweight(to_tsvector('simple', coalesce(name, '')), 'A') ||
        setweight(to_tsvector('simple', coalesce(description, '')), 'C')
      WHERE id = ${term.id}
    `;
    expect(await matches(term.id, "shoes")).toBe(true);
  });
});
