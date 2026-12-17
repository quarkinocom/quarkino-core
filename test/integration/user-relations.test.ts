import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { Prisma } from "../../src/generated/prisma/client.js";
import {
  addRelation,
  countRelations,
  groupRelationTotals,
  heldRelations,
  listRelations,
  relationTotalsForEntries,
  removeRelation,
} from "../../src/services/user/user-relation.service.js";
import {
  countSavedArticles,
  listSavedArticles,
  removeSavedArticle,
  saveArticle,
} from "../../src/repositories/case/saved-article.repository.js";

/**
 * M44 T44.3 — the typed relation edge, and the saving table folded into it.
 *
 * Scenarios (S1..S12):
 *   S1  a product and an article are favourited into the ONE table, same type
 *   S2  favouriting twice is idempotent — one row, and the timestamp holds
 *   S3  an unknown relation type is refused at write
 *   S4  an undeclared target type is refused at write
 *   S5  a target that does not exist is refused at write
 *   S6  "my list" is served by an index — asserted by the query plan
 *   S7  "this target's count" is served by an index — asserted by the query plan
 *   S8  a per-target count aggregates across sister locales
 *   S9  deleting a target removes its relations — by MECHANISM, not by hope
 *   S10 the saved-article surface keeps its shape over the new storage
 *   S11 a saved article whose entry was deleted drops out rather than half-rendering
 *   S12 removal is idempotent
 */

async function makeType(key: string) {
  return prisma.contentType.upsert({
    where: { key },
    update: {},
    create: { key, name: key, kind: "COLLECTION" },
  });
}

async function makeEntry(typeId: string, slug: string, locale = "en", groupId?: string) {
  return prisma.entry.create({
    data: {
      contentTypeId: typeId,
      title: slug,
      slug,
      urlEncode: `${slug}-${locale}`,
      locale,
      status: "PUBLISHED",
      data: {},
      ...(groupId ? { translationGroupId: groupId } : {}),
    },
  });
}

async function makeUser(email: string) {
  return prisma.user.create({ data: { email } });
}

/** The plan for a statement, as one string. */
async function planFor(sql: string): Promise<string> {
  const rows = await prisma.$queryRawUnsafe<{ "QUERY PLAN": string }[]>(`EXPLAIN ${sql}`);
  return rows.map((r) => r["QUERY PLAN"]).join("\n");
}

/**
 * Enough rows that the planner has a real choice, and statistics to make it
 * from.
 *
 * A plan assertion against an empty table proves nothing: Postgres will pick an
 * index scan or a sequential scan on twenty rows more or less arbitrarily,
 * because at that size both are free. Eight thousand rows across two hundred
 * people and a thousand targets is where a missing index starts costing
 * something, and `ANALYZE` is what makes the choice come from statistics rather
 * than from defaults.
 */
async function seedForPlanning(): Promise<void> {
  // Real accounts: the edge carries a foreign key to `users`, and seeding
  // around it would be seeding a table shape that does not exist.
  await prisma.$executeRawUnsafe(`
    INSERT INTO users (id, email, created_at, updated_at)
    SELECT 'user-' || i, 'planner-' || i || '@example.com', NOW(), NOW()
    FROM generate_series(0, 199) AS i
    ON CONFLICT DO NOTHING
  `);
  await prisma.$executeRawUnsafe(`
    INSERT INTO user_relations (id, user_id, target_type, target_id, type, created_at)
    SELECT
      'rel-' || i,
      'user-' || (i % 200),
      'entry',
      -- Decorrelated from the user on purpose. Deriving both from the same
      -- modulus gives 200 distinct tuples out of 8000 rows, the unique index
      -- swallows the rest, and the planner then correctly prefers a sequential
      -- scan over a table that is 200 rows long — which would look like a
      -- missing index and is nothing of the kind.
      'entry-' || ((i * 7919) % 1000),
      CASE WHEN i % 37 = 0 THEN 'follow' ELSE 'favourite' END,
      NOW() - (i || ' minutes')::interval
    FROM generate_series(1, 8000) AS i
    ON CONFLICT DO NOTHING
  `);
  await prisma.$executeRawUnsafe(`ANALYZE user_relations`);
}

beforeEach(async () => {
  await resetDatabase();
});

/** No entitlement filter: these tests are about the edge, not the membership gate (F-055). */
const ANY_ENTITLEMENT = Prisma.sql`TRUE`;

describe("T44.3a — the typed relation edge", () => {
  it("S1 — a product and an article land in one table under one type", async () => {
    const articles = await makeType("article");
    const products = await makeType("product");
    const piece = await makeEntry(articles.id, "piece");
    const bag = await makeEntry(products.id, "bag");
    const user = await makeUser("a@example.com");

    await addRelation(user.id, { targetType: "entry", targetId: piece.id, type: "favourite" });
    await addRelation(user.id, { targetType: "entry", targetId: bag.id, type: "favourite" });

    const rows = await prisma.userRelation.findMany({ where: { userId: user.id } });
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((r) => r.type))).toEqual(new Set(["favourite"]));
  });

  it("S2 — favouriting the same target twice is one row, and does not move the timestamp", async () => {
    const type = await makeType("article");
    const entry = await makeEntry(type.id, "s2");
    const user = await makeUser("b@example.com");
    const ref = { targetType: "entry", targetId: entry.id, type: "favourite" };

    await addRelation(user.id, ref);
    const first = await prisma.userRelation.findFirstOrThrow({ where: { userId: user.id } });
    await addRelation(user.id, ref);

    expect(await countRelations(user.id, "favourite")).toBe(1);
    const again = await prisma.userRelation.findFirstOrThrow({ where: { userId: user.id } });
    // Re-saving must not reorder a "recently saved" list under the person.
    expect(again.createdAt.toISOString()).toBe(first.createdAt.toISOString());
  });

  it("S3/S4 — an unknown type or an undeclared target type is refused at write", async () => {
    const type = await makeType("article");
    const entry = await makeEntry(type.id, "s3");
    const user = await makeUser("c@example.com");

    await expect(
      addRelation(user.id, { targetType: "entry", targetId: entry.id, type: "bookmark" }),
    ).rejects.toMatchObject({ statusCode: 400, messageKey: "content.relation_type_unknown" });

    await expect(
      addRelation(user.id, { targetType: "order", targetId: entry.id, type: "favourite" }),
    ).rejects.toMatchObject({ statusCode: 400, messageKey: "content.relation_target_unknown" });

    expect(await prisma.userRelation.count()).toBe(0);
  });

  it("S5 — an edge cannot be created against a target that does not exist", async () => {
    const user = await makeUser("d@example.com");
    await expect(
      addRelation(user.id, { targetType: "entry", targetId: "nope", type: "favourite" }),
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  it("S6 — my list is served by an index, not by a scan", async () => {
    await seedForPlanning();
    const plan = await planFor(
      `SELECT * FROM user_relations WHERE user_id = 'user-7' AND type = 'favourite' ORDER BY created_at DESC`,
    );
    // The plan, not the timing: a small table is fast with a sequential scan,
    // which is exactly why a stopwatch cannot prove this.
    expect(plan).toContain("user_relations_user_id_type_created_at_idx");
    expect(plan).not.toMatch(/Seq Scan on user_relations/);
  });

  it("S7 — a target's count is served by an index, not by a scan", async () => {
    await seedForPlanning();
    const plan = await planFor(
      `SELECT count(*) FROM user_relations WHERE target_type = 'entry' AND target_id = 'entry-7' AND type = 'favourite'`,
    );
    expect(plan).toContain("user_relations_target_type_target_id_type_idx");
    expect(plan).not.toMatch(/Seq Scan on user_relations/);
  });

  it("the plan harness can tell an index scan from a scan — so S6/S7 can fail", async () => {
    await seedForPlanning();
    // A predicate no index leads with. If this came back claiming an index
    // scan, the two assertions above would be passing for a reason that has
    // nothing to do with the indexes they name — which is how a plan test rots
    // into a test of nothing.
    const plan = await planFor(
      `SELECT * FROM user_relations WHERE created_at > NOW() - interval '1 day'`,
    );
    expect(plan).toMatch(/Seq Scan on user_relations/);
    expect(plan).not.toContain("user_relations_user_id_type_created_at_idx");
  });

  it("S8 — a target's count aggregates across sister locales", async () => {
    const type = await makeType("article");
    const en = await makeEntry(type.id, "s8", "en");
    const it = await makeEntry(type.id, "s8", "it", en.translationGroupId);
    const a = await makeUser("e@example.com");
    const b = await makeUser("f@example.com");
    await addRelation(a.id, { targetType: "entry", targetId: en.id, type: "favourite" });
    await addRelation(b.id, { targetType: "entry", targetId: it.id, type: "favourite" });

    const perEntry = await relationTotalsForEntries("favourite", [en.id, it.id]);
    expect(perEntry.get(en.id)).toBe(1);
    expect(perEntry.get(it.id)).toBe(1);

    const perGroup = await groupRelationTotals("favourite", [
      { translationGroupId: en.translationGroupId, organizationId: en.organizationId },
    ]);
    expect(perGroup.get(en.translationGroupId)).toBe(2);
  });

  it("S9 — deleting a target removes its relations, through a database mechanism", async () => {
    const type = await makeType("article");
    const entry = await makeEntry(type.id, "s9");
    const survivor = await makeEntry(type.id, "s9-other");
    const user = await makeUser("g@example.com");
    await addRelation(user.id, { targetType: "entry", targetId: entry.id, type: "favourite" });
    await addRelation(user.id, { targetType: "entry", targetId: survivor.id, type: "favourite" });

    // The rows exist BEFORE the delete. Without this the assertion below would
    // be satisfied by a trigger that never fired against a row that was never
    // there — a count can fake "the cleanup worked" when nothing needed
    // cleaning.
    expect(await prisma.userRelation.count({ where: { targetId: entry.id } })).toBe(1);

    // Deliberately a RAW delete: the point of AC6 is that the cleanup happens
    // for a delete this codebase did not issue. Going through a service would
    // prove only that the service remembers.
    await prisma.$executeRawUnsafe(`DELETE FROM entries WHERE id = '${entry.id}'`);

    const left = await prisma.userRelation.findMany({ where: { userId: user.id } });
    expect(left).toHaveLength(1);
    expect(left[0]!.targetId).toBe(survivor.id);
  });

  it("reports what this person holds across a page in one query", async () => {
    const type = await makeType("article");
    const a = await makeEntry(type.id, "held-a");
    const b = await makeEntry(type.id, "held-b");
    const user = await makeUser("h@example.com");
    await addRelation(user.id, { targetType: "entry", targetId: a.id, type: "favourite" });

    const held = await heldRelations(user.id, "favourite", "entry", [a.id, b.id]);
    expect(held.has(a.id)).toBe(true);
    expect(held.has(b.id)).toBe(false);
  });

  it("S12 — removal is idempotent and lists come back newest first", async () => {
    const type = await makeType("article");
    const one = await makeEntry(type.id, "r1");
    const two = await makeEntry(type.id, "r2");
    const user = await makeUser("i@example.com");
    await addRelation(user.id, { targetType: "entry", targetId: one.id, type: "favourite" });
    await addRelation(user.id, { targetType: "entry", targetId: two.id, type: "favourite" });

    const list = await listRelations(user.id, "favourite");
    expect(list.map((r) => r.targetId)).toEqual([two.id, one.id]);

    const ref = { targetType: "entry", targetId: one.id, type: "favourite" };
    await removeRelation(user.id, ref);
    await removeRelation(user.id, ref);
    expect(await countRelations(user.id, "favourite")).toBe(1);
  });
});

describe("T44.3b — the saved-article surface over the new storage", () => {
  it("S10 — keeps its shape: the same fields, the same order, the same idempotence", async () => {
    const type = await makeType("article");
    const one = await makeEntry(type.id, "saved-one");
    const two = await makeEntry(type.id, "saved-two");
    const user = await makeUser("j@example.com");

    await saveArticle(user.id, one.id);
    await saveArticle(user.id, one.id);
    await saveArticle(user.id, two.id);

    expect(await countSavedArticles(user.id, ANY_ENTITLEMENT)).toBe(2);
    const rows = await listSavedArticles(user.id, ANY_ENTITLEMENT);
    expect(rows.map((r) => r.entryId)).toEqual([two.id, one.id]);
    expect(rows[0]).toMatchObject({
      entryId: two.id,
      entry: { id: two.id, title: "saved-two", slug: "saved-two", contentType: { key: "article" } },
    });
    expect(rows[0]!.createdAt).toBeInstanceOf(Date);

    // And it is genuinely the new table underneath.
    expect(
      await prisma.userRelation.count({
        where: { userId: user.id, type: "favourite", targetType: "entry" },
      }),
    ).toBe(2);
  });

  it("S11 — a saved article whose entry was deleted drops out of the list", async () => {
    const type = await makeType("article");
    const entry = await makeEntry(type.id, "gone");
    const user = await makeUser("k@example.com");
    await saveArticle(user.id, entry.id);

    await prisma.entry.update({ where: { id: entry.id }, data: { deletedAt: new Date() } });

    // A soft delete leaves the edge — the piece may come back — but the list
    // must not render a row with no title, and the count agrees with the list
    // (F-055: both read the same predicate).
    expect(await listSavedArticles(user.id, ANY_ENTITLEMENT)).toEqual([]);
    expect(await countSavedArticles(user.id, ANY_ENTITLEMENT)).toBe(0);
    expect(await prisma.userRelation.count({ where: { userId: user.id } })).toBe(1);
  });

  it("S12 — removing a saved article is idempotent", async () => {
    const type = await makeType("article");
    const entry = await makeEntry(type.id, "rm");
    const user = await makeUser("l@example.com");
    await saveArticle(user.id, entry.id);

    await removeSavedArticle(user.id, entry.id);
    await removeSavedArticle(user.id, entry.id);
    expect(await countSavedArticles(user.id, ANY_ENTITLEMENT)).toBe(0);
  });

  it("no SavedArticle model remains in the schema (AC3)", async () => {
    const rows = await prisma.$queryRawUnsafe<{ exists: boolean }[]>(
      `SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'saved_articles') AS exists`,
    );
    expect(rows[0]!.exists).toBe(false);
    expect("savedArticle" in prisma).toBe(false);
  });
});
