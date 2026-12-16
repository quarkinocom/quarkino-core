import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";

// T17.1 — proves the entries.search_vector trigger, weighting, GIN, and backfill
// against a real Postgres. The column is Unsupported in Prisma, so every read is
// raw SQL.
//
// Scenarios:
//  S1 an insert populates search_vector (trigger fires; no app code writes it).
//  S2 weights: title lexeme = A, a data-field value = C, seo meta = D.
//  S3 a data-only word (not in title/slug) is findable via @@.
//  S4 updating a data field refreshes the vector (new word becomes findable).
//  S5 backfill: a row whose vector was cleared becomes searchable again.
//  S6 safety: a title carrying SQL/tsquery metacharacters is indexed, not executed.

beforeEach(async () => {
  await resetDatabase();
});

async function makeType(key: string) {
  return prisma.contentType.create({ data: { key, name: key, kind: "COLLECTION" } });
}

/** Raw read of an entry's tsvector as text (e.g. "laptop:1A gaming:2C"). */
async function vectorText(id: string): Promise<string | null> {
  const rows = await prisma.$queryRaw<{ v: string | null }[]>`
    SELECT search_vector::text AS v FROM entries WHERE id = ${id}
  `;
  return rows[0]?.v ?? null;
}

/** Whether an entry matches a to_tsquery term under the given config. */
async function matches(id: string, term: string, cfg = "english"): Promise<boolean> {
  const rows = await prisma.$queryRaw<{ ok: boolean }[]>`
    SELECT (search_vector @@ to_tsquery(${cfg}::regconfig, ${term})) AS ok
    FROM entries WHERE id = ${id}
  `;
  return rows[0]?.ok ?? false;
}

describe("entries.search_vector (T17.1)", () => {
  it("S1+S2: an insert populates a weighted vector (title=A, data=C, seo=D)", async () => {
    const type = await makeType("article");
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Zephyr",
        slug: "zephyr",
        data: { body: "Quasar" },
        seo: { metaTitle: "Nebula", metaDescription: "Pulsar" },
      },
    });

    const v = await vectorText(entry.id);
    expect(v).not.toBeNull();
    // In the ::text form lexemes are quoted with their weight label appended:
    // "'zephyr':1A". Weight D is the default and prints WITHOUT a letter.
    expect(v).toMatch(/'zephyr':\d+A/);
    expect(v).toMatch(/'quasar':\d+C/);
    // seo → weight D: present with a position but no A/B/C label.
    expect(v).toMatch(/'nebula':\d+(?![A-D])/);
    expect(v).toMatch(/'pulsar':\d+(?![A-D])/);
  });

  it("S3: a word only in a data field (not title/slug) is findable", async () => {
    const type = await makeType("article");
    const entry = await prisma.entry.create({
      data: { contentTypeId: type.id, title: "Cover", slug: "cover", data: { body: "Helios" } },
    });
    expect(await matches(entry.id, "helios")).toBe(true);
    expect(await matches(entry.id, "cover")).toBe(true);
    expect(await matches(entry.id, "absent")).toBe(false);
  });

  it("S4: updating a data field refreshes the vector", async () => {
    const type = await makeType("article");
    const entry = await prisma.entry.create({
      data: { contentTypeId: type.id, title: "Cover", slug: "cover", data: { body: "Helios" } },
    });
    await prisma.entry.update({ where: { id: entry.id }, data: { data: { body: "Andromeda" } } });

    expect(await matches(entry.id, "andromeda")).toBe(true);
    expect(await matches(entry.id, "helios")).toBe(false);
  });

  it("S5: backfill re-indexes a row whose vector was cleared", async () => {
    const type = await makeType("article");
    const entry = await prisma.entry.create({
      data: { contentTypeId: type.id, title: "Orion", slug: "orion", data: {} },
    });
    // Clearing only search_vector does not touch the trigger's watched columns,
    // so the vector stays NULL — the state of a row created before the migration.
    await prisma.$executeRaw`UPDATE entries SET search_vector = NULL WHERE id = ${entry.id}`;
    expect(await vectorText(entry.id)).toBeNull();

    // The migration's backfill statement re-populates it.
    await prisma.$executeRaw`
      UPDATE entries SET search_vector =
        setweight(to_tsvector(content_search_config(locale), coalesce(title, '')), 'A') ||
        setweight(jsonb_to_tsvector(content_search_config(locale), coalesce(data, '{}'::jsonb), '["string"]'), 'C') ||
        setweight(to_tsvector(content_search_config(locale), coalesce(seo ->> 'metaTitle', '') || ' ' || coalesce(seo ->> 'metaDescription', '')), 'D')
      WHERE id = ${entry.id}
    `;
    expect(await vectorText(entry.id)).not.toBeNull();
    expect(await matches(entry.id, "orion")).toBe(true);
  });

  it("S6: a title with SQL/tsquery metacharacters is indexed as data, not executed", async () => {
    const type = await makeType("article");
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Robert'); DROP TABLE entries; -- & | :*",
        slug: "bobby",
        data: {},
      },
    });
    // The table still exists and the row got a vector containing the safe tokens.
    const v = await vectorText(entry.id);
    expect(v).not.toBeNull();
    expect(await matches(entry.id, "robert")).toBe(true);
    expect(await prisma.entry.count()).toBe(1);
  });

  it("S7: locale drives the config — a non-en entry uses simple (no stemming)", async () => {
    const type = await makeType("article");
    // "running" stems to "run" under english; under simple it stays "running".
    const en = await prisma.entry.create({
      data: { contentTypeId: type.id, title: "running", slug: "r-en", locale: "en", data: {} },
    });
    const fa = await prisma.entry.create({
      data: { contentTypeId: type.id, title: "running", slug: "r-fa", locale: "fa", data: {} },
    });
    // english: the stem "run" matches; simple: only the exact token "running".
    expect(await matches(en.id, "run", "english")).toBe(true);
    expect(await matches(fa.id, "running", "simple")).toBe(true);
    expect(await matches(fa.id, "run", "simple")).toBe(false);
  });
});
