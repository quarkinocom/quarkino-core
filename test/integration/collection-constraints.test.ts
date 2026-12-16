import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * What the DATABASE refuses about a collection (M52 T52.2, #553 AC 2/3/6/9).
 *
 * Every assertion here goes around the service on purpose. A service-level test
 * of "exactly one member reference" passes against no constraint at all — it
 * proves the service, which is the half that holds until somebody writes a
 * second code path, and an import, a backfill or a future bulk endpoint is
 * exactly that second path. So these write raw SQL and read the error.
 */
const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { prisma, resetDatabase } = await import("../helpers/db.js");

const uid = () => Math.random().toString(36).slice(2, 10);

/** Insert a `collection_items` row through raw SQL — no service, no Prisma validation. */
function rawItem(
  collectionId: string,
  position: number,
  member: { entryId?: string; termId?: string; userId?: string },
) {
  return prisma.$executeRaw`
    INSERT INTO "collection_items" ("id", "collection_id", "position", "entry_id", "term_id", "user_id")
    VALUES (${`ci-${uid()}`}, ${collectionId}, ${position},
            ${member.entryId ?? null}, ${member.termId ?? null}, ${member.userId ?? null})`;
}

describe("the collection constraints, asserted through raw SQL (T52.2)", () => {
  let collectionId: string;
  let otherCollectionId: string;
  let entryId: string;
  let termId: string;
  let userId: string;

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();

    collectionId = (
      await prisma.collection.create({ data: { key: `rail-${uid()}`, title: "Rail" } })
    ).id;
    otherCollectionId = (
      await prisma.collection.create({ data: { key: `rail-${uid()}`, title: "Other" } })
    ).id;

    const contentType = await prisma.contentType.create({
      data: { key: `ct-${uid()}`, name: "CT", kind: "COLLECTION" },
    });
    entryId = (
      await prisma.entry.create({
        data: { contentTypeId: contentType.id, title: "E", slug: `e-${uid()}`, data: {} },
      })
    ).id;
    const taxonomy = await prisma.taxonomy.create({ data: { key: `tx-${uid()}`, name: "Tx" } });
    termId = (
      await prisma.term.create({ data: { taxonomyId: taxonomy.id, name: "T", slug: `t-${uid()}` } })
    ).id;
    userId = (await prisma.user.create({ data: { email: `u-${uid()}@x.com` } })).id;
  });

  it("AC1 — two member references in one row are refused by the database", async () => {
    await expect(rawItem(collectionId, 0, { entryId, termId })).rejects.toThrow(
      /collection_items_exactly_one_member/,
    );
    // All three pairs, because a check written as a chain of ORs can be right
    // about two of them and wrong about the third.
    await expect(rawItem(collectionId, 0, { entryId, userId })).rejects.toThrow(
      /collection_items_exactly_one_member/,
    );
    await expect(rawItem(collectionId, 0, { termId, userId })).rejects.toThrow(
      /collection_items_exactly_one_member/,
    );
    await expect(rawItem(collectionId, 0, { entryId, termId, userId })).rejects.toThrow(
      /collection_items_exactly_one_member/,
    );
    expect(await prisma.collectionItem.count()).toBe(0);
  });

  it("AC2 — a row with NO member reference is refused by the database", async () => {
    await expect(rawItem(collectionId, 0, {})).rejects.toThrow(
      /collection_items_exactly_one_member/,
    );
    expect(await prisma.collectionItem.count()).toBe(0);
  });

  it("AC1/AC2 — exactly one is accepted, once per member type", async () => {
    // The refusals above prove nothing on their own: a constraint of `false`
    // would pass all of them.
    await rawItem(collectionId, 0, { entryId });
    await rawItem(collectionId, 1, { termId });
    await rawItem(collectionId, 2, { userId });
    const rows = await prisma.collectionItem.findMany({
      where: { collectionId },
      orderBy: { position: "asc" },
    });
    expect(rows.map((r) => [r.entryId, r.termId, r.userId])).toEqual([
      [entryId, null, null],
      [null, termId, null],
      [null, null, userId],
    ]);
  });

  it("AC3 — two rows at the same position in one collection are refused", async () => {
    await rawItem(collectionId, 0, { entryId });
    await expect(rawItem(collectionId, 0, { termId })).rejects.toThrow(
      /collection_items_collection_id_position_key/,
    );
    expect(await prisma.collectionItem.count({ where: { collectionId } })).toBe(1);
  });

  it("AC4 — the same position in two DIFFERENT collections is accepted", async () => {
    await rawItem(collectionId, 0, { entryId });
    await rawItem(otherCollectionId, 0, { entryId });
    const rows = await prisma.collectionItem.findMany({ where: { position: 0 } });
    expect(rows.map((r) => r.collectionId).sort()).toEqual(
      [collectionId, otherCollectionId].sort(),
    );
  });

  it("#553 AC9 — the same member twice in one collection is refused by the database", async () => {
    // Not the service deduplicating it: the unique index. Postgres treats NULLs
    // as DISTINCT, so many rows may share a null `entry_id` — which is what
    // makes a per-column unique index usable here at all.
    await rawItem(collectionId, 0, { entryId });
    await expect(rawItem(collectionId, 1, { entryId })).rejects.toThrow(
      /collection_items_collection_id_entry_id_key/,
    );
    await rawItem(collectionId, 1, { termId });
    await expect(rawItem(collectionId, 2, { termId })).rejects.toThrow(
      /collection_items_collection_id_term_id_key/,
    );
    await rawItem(collectionId, 2, { userId });
    await expect(rawItem(collectionId, 3, { userId })).rejects.toThrow(
      /collection_items_collection_id_user_id_key/,
    );
    // The NULLs-are-distinct half, asserted rather than assumed: three rows
    // coexist, each with two null member columns.
    expect(await prisma.collectionItem.count({ where: { collectionId } })).toBe(3);
    // …and the same member in ANOTHER collection is fine.
    await rawItem(otherCollectionId, 0, { entryId });
    expect(await prisma.collectionItem.count({ where: { entryId } })).toBe(2);
  });

  it("AC5 — deleting the underlying Entry, Term or User takes the item with it", async () => {
    await rawItem(collectionId, 0, { entryId });
    await rawItem(collectionId, 1, { termId });
    await rawItem(collectionId, 2, { userId });

    // Once per member type — three deletes, three assertions. Read the SURVIVING
    // rows rather than a count: a count cannot tell "the entry's row went" from
    // "some row went", and this table has three ways to hold a member. In
    // position order: without an ORDER BY, Postgres returns heap order, which
    // the cascade is free to change, and did.
    const surviving = async () =>
      (
        await prisma.collectionItem.findMany({
          where: { collectionId },
          orderBy: { position: "asc" },
        })
      ).map((r) => r.position);
    await prisma.entry.delete({ where: { id: entryId } });
    expect(await surviving()).toEqual([1, 2]);

    await prisma.term.delete({ where: { id: termId } });
    expect(await surviving()).toEqual([2]);

    await prisma.user.delete({ where: { id: userId } });
    expect(await prisma.collectionItem.findMany({ where: { collectionId } })).toEqual([]);
    // The collection itself survives its members emptying out.
    expect(await prisma.collection.findUnique({ where: { id: collectionId } })).not.toBeNull();
  });

  it("AC5 — deleting the collection takes its items, and nothing else", async () => {
    await rawItem(collectionId, 0, { entryId });
    await rawItem(otherCollectionId, 0, { entryId });
    await prisma.collection.delete({ where: { id: collectionId } });
    expect((await prisma.collectionItem.findMany()).map((r) => r.collectionId)).toEqual([
      otherCollectionId,
    ]);
    // The member is not a property of the collection — deleting the rail must
    // not delete the article it featured.
    expect(await prisma.entry.findUnique({ where: { id: entryId } })).not.toBeNull();
  });

  it("AC6 — `key` is unique per organisation, not globally", async () => {
    const orgA = await prisma.organization.create({
      data: { key: `a-${uid()}`, name: "A" },
    });
    const orgB = await prisma.organization.create({
      data: { key: `b-${uid()}`, name: "B" },
    });
    // Both tenants hold `homepage-rail`, which is the ordinary case.
    await prisma.collection.create({
      data: { organizationId: orgA.id, key: "homepage-rail", title: "A's rail" },
    });
    await prisma.collection.create({
      data: { organizationId: orgB.id, key: "homepage-rail", title: "B's rail" },
    });
    expect(await prisma.collection.count({ where: { key: "homepage-rail" } })).toBe(2);

    // …and twice within ONE organisation is refused.
    await expect(
      prisma.collection.create({
        data: { organizationId: orgA.id, key: "homepage-rail", title: "again" },
      }),
    ).rejects.toThrow(/collections_organization_id_key_key|Unique constraint/);
  });
});
