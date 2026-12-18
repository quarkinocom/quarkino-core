import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { findContentTypeById } from "../../src/repositories/content/content-type.repository.js";
import { resolveFields } from "../../src/services/content/entry-mappers.js";
import { withheldFromPublic } from "../../src/services/content/entry-field-access.js";
import type { Prisma } from "../../src/generated/prisma/client.js";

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

/**
 * 🔒 F-653 — the vector and the snippet withhold what the public read withholds.
 *
 * The rule has two definitions, because a trigger cannot call TypeScript:
 * `unreadableKeys(specs, PUBLIC_FIELD_ACCESS)` for the read, and the SQL
 * `content_public_withheld_keys(type)` for the index. This runs one corpus
 * through both. A change to either that the other does not follow turns it red.
 */
describe("content_public_withheld_keys agrees with withheldFromPublic (F-653)", () => {
  async function field(
    typeId: string,
    key: string,
    sortOrder: number,
    over: { readPermission?: string; writePermission?: string; computed?: Prisma.InputJsonValue },
  ) {
    const def = await prisma.contentFieldDefinition.create({
      data: { key, label: key, type: "TEXT" },
    });
    await prisma.contentTypeField.create({
      data: {
        contentTypeId: typeId,
        fieldId: def.id,
        sortOrder,
        readPermission: over.readPermission ?? null,
        writePermission: over.writePermission ?? null,
        ...(over.computed !== undefined ? { computed: over.computed } : {}),
      },
    });
  }

  async function sqlWithheld(typeId: string): Promise<string[]> {
    const rows = await prisma.$queryRaw<{ keys: string[] }[]>`
      SELECT content_public_withheld_keys(${typeId}) AS keys
    `;
    return [...(rows[0]?.keys ?? [])].sort();
  }

  async function tsWithheld(typeId: string): Promise<string[]> {
    const type = await findContentTypeById(typeId);
    return [...withheldFromPublic(resolveFields(type!))].sort();
  }

  it("S8: the same keys, for a corpus of every way a field becomes withheld", async () => {
    const type = await makeType("ledger");
    let n = 0;
    const add = (key: string, over: Parameters<typeof field>[3] = {}) =>
      field(type.id, key, n++, over);
    await add("plain");
    await add("secret", { readPermission: "content.edit" });
    // A write permission alone says nothing about the public read.
    await add("write_only", { writePermission: "content.edit" });
    await add("from_plain", { computed: { op: "concat", args: [{ field: "plain" }, " x"] } });
    await add("from_secret", { computed: { op: "concat", args: [{ field: "secret" }] } });
    // Transitive: a computation over a computation over the withheld field,
    // declared BEFORE the field it reads, so a single pass would miss it.
    await add("nested", {
      computed: { op: "coalesce", args: [{ op: "concat", args: [{ field: "chain" }] }, "y"] },
    });
    await add("chain", { computed: { op: "concat", args: [{ field: "from_secret" }] } });
    await add("from_write_only", { computed: { op: "concat", args: [{ field: "write_only" }] } });

    const expected = ["chain", "from_secret", "nested", "secret"];
    expect(await tsWithheld(type.id)).toEqual(expected);
    expect(await sqlWithheld(type.id)).toEqual(expected);
  });

  it("S9: a type that withholds nothing has nothing removed, in both", async () => {
    const type = await makeType("open");
    await field(type.id, "a", 0, {});
    await field(type.id, "b", 1, { computed: { op: "concat", args: [{ field: "a" }] } });
    expect(await tsWithheld(type.id)).toEqual([]);
    expect(await sqlWithheld(type.id)).toEqual([]);
  });

  it("S10: the vector keeps the readable field and drops the withheld one", async () => {
    const type = await makeType("article");
    await field(type.id, "body", 0, {});
    await field(type.id, "secret", 1, { readPermission: "content.edit" });
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Plan",
        slug: "plan",
        data: { body: "quasar", secret: "zirconium" },
      },
    });
    expect(await matches(entry.id, "quasar")).toBe(true);
    expect(await matches(entry.id, "zirconium")).toBe(false);
    expect(await vectorText(entry.id)).not.toContain("zirconium");
  });
});
