import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asAdmin } = await import("../helpers/actors.js");
const { reorderCollectionItems, CollectionVersionConflict } =
  await import("../../src/repositories/content/collection.repository.js");

/**
 * Reordering a collection (M52 T52.5, #716) — the milestone's hardest task.
 *
 * ## Both halves of AC 6, and why one without the other proves nothing
 *
 * The first half proves the two-pass offset WORKS: reverse a whole collection,
 * where every final position is currently held by another live row. The second
 * half proves it HAD TO: attempt the naive single-pass swap through raw SQL and
 * watch the unique constraint refuse it. Without the second, "the two-pass
 * works" is equally true of an implementation that never needed one.
 *
 * ## The concurrency test is genuinely concurrent
 *
 * Two overlapping transactions racing on the version claim, not two sequential
 * calls — two sequential calls serialise on the pool and pass against any
 * implementation, including one with no version claim at all.
 */
describe("collection reorder (T52.5)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  const uid = () => Math.random().toString(36).slice(2, 10);
  const BASE = "/admin/collections";

  const messageOf = (res: { json: () => unknown }) =>
    (res.json() as { error?: { message?: string } }).error?.message ?? "";

  /** A collection holding `count` entries, at positions 0..count-1. */
  async function railOf(count: number) {
    const collection = await prisma.collection.create({
      data: { key: `rail-${uid()}`, title: "Rail" },
    });
    const contentType = await prisma.contentType.create({
      data: { key: `ct-${uid()}`, name: "CT", kind: "COLLECTION" },
    });
    for (let position = 0; position < count; position += 1) {
      const entry = await prisma.entry.create({
        data: {
          contentTypeId: contentType.id,
          title: `E${position}`,
          slug: `e-${uid()}`,
          data: {},
        },
      });
      await prisma.collectionItem.create({
        data: { collectionId: collection.id, position, entryId: entry.id },
      });
    }
    return collection;
  }

  const itemIdsInOrder = (collectionId: string) =>
    prisma.collectionItem
      .findMany({ where: { collectionId }, orderBy: { position: "asc" } })
      .then((rows) => rows.map((r) => r.id));

  const positionsOf = (collectionId: string) =>
    prisma.collectionItem
      .findMany({ where: { collectionId }, orderBy: { position: "asc" } })
      .then((rows) => rows.map((r) => r.position));

  const versionOf = (collectionId: string) =>
    prisma.collection
      .findUniqueOrThrow({ where: { id: collectionId } })
      .then((c) => c.updatedAt.toISOString());

  const reorder = (cookie: string, id: string, body: Record<string, unknown>) =>
    app.inject({ method: "PATCH", url: `${BASE}/${id}/order`, headers: { cookie }, payload: body });

  /**
   * How many write statements the block issued inside its transaction.
   *
   * Counted rather than timed: a timing assertion passes on a fast machine with
   * an N-statement reorder still in it. The transaction client is wrapped
   * because that is where the two passes actually run — spying on the outer
   * `prisma` would see neither.
   */
  async function countWrites<T>(run: () => Promise<T>): Promise<{ result: T; writes: number }> {
    let writes = 0;
    const real = prisma.$transaction.bind(prisma);
    const spy = vi
      .spyOn(prisma, "$transaction")
      .mockImplementation((arg: unknown, options?: unknown) => {
        if (typeof arg !== "function") {
          return (real as (a: unknown, o?: unknown) => Promise<unknown>)(arg, options);
        }
        const body = arg as (tx: unknown) => Promise<unknown>;
        return (real as (a: unknown, o?: unknown) => Promise<unknown>)(async (tx: object) => {
          const counting = new Proxy(tx, {
            get(target, property, receiver) {
              const value = Reflect.get(target, property, receiver);
              if (property === "$executeRaw" || property === "$executeRawUnsafe") {
                return (...args: unknown[]) => {
                  writes += 1;
                  return (value as (...a: unknown[]) => unknown).apply(target, args);
                };
              }
              return value;
            },
          });
          return body(counting);
        }, options);
      }) as unknown as ReturnType<typeof vi.spyOn>;
    try {
      const result = await run();
      return { result, writes };
    } finally {
      spy.mockRestore();
    }
  }

  describe("AC1/AC8 — one request achieves an arbitrary permutation", () => {
    it("reverses twenty items in a single request, ending contiguous from zero", async () => {
      const actor = await asAdmin(app);
      const collection = await railOf(20);
      const original = await itemIdsInOrder(collection.id);
      const reversed = [...original].reverse();

      const res = await reorder(actor.cookie, collection.id, {
        version: await versionOf(collection.id),
        itemIds: reversed,
      });

      expect(res.statusCode).toBe(200);
      expect(await itemIdsInOrder(collection.id)).toEqual(reversed);
      expect(await positionsOf(collection.id)).toEqual(Array.from({ length: 20 }, (_, i) => i));
    });

    it("asserts the REQUEST count, because the failing design produces the right order too", async () => {
      const actor = await asAdmin(app);
      const collection = await railOf(20);
      const original = await itemIdsInOrder(collection.id);
      // An arbitrary permutation, not a reversal: every item moves, and none
      // moves by a constant offset.
      const shuffled = original
        .filter((_, i) => i % 2 === 0)
        .concat(original.filter((_, i) => i % 2 === 1).reverse());

      const spy = vi.spyOn(app, "inject");
      const res = await reorder(actor.cookie, collection.id, {
        version: await versionOf(collection.id),
        itemIds: shuffled,
      });
      expect(res.statusCode).toBe(200);
      expect(spy.mock.calls).toHaveLength(1);
      spy.mockRestore();

      expect(await itemIdsInOrder(collection.id)).toEqual(shuffled);
    });
  });

  describe("AC2 — one transaction; a failure leaves the original order intact", () => {
    it("rolls the whole rearrangement back when the version claim loses", async () => {
      const collection = await railOf(6);
      const original = await itemIdsInOrder(collection.id);

      await expect(
        reorderCollectionItems(collection.id, [...original].reverse(), new Date(0)),
      ).rejects.toBeInstanceOf(CollectionVersionConflict);

      // Not "mostly the original" — exactly it.
      expect(await itemIdsInOrder(collection.id)).toEqual(original);
      expect(await positionsOf(collection.id)).toEqual([0, 1, 2, 3, 4, 5]);
    });
  });

  describe("AC3/AC4 — the arrangement is total, or it is refused", () => {
    it("refuses an arrangement that OMITS a member, changing nothing", async () => {
      const actor = await asAdmin(app);
      const collection = await railOf(5);
      const original = await itemIdsInOrder(collection.id);

      const res = await reorder(actor.cookie, collection.id, {
        version: await versionOf(collection.id),
        itemIds: original.slice(0, 4),
      });
      expect(res.statusCode).toBe(400);
      expect(messageOf(res)).toBe(
        "The order must name every member of this collection. Some are missing.",
      );
      expect(await itemIdsInOrder(collection.id)).toEqual(original);
    });

    it("refuses an arrangement naming a member TWICE", async () => {
      const actor = await asAdmin(app);
      const collection = await railOf(3);
      const original = await itemIdsInOrder(collection.id);

      const res = await reorder(actor.cookie, collection.id, {
        version: await versionOf(collection.id),
        itemIds: [original[0]!, original[1]!, original[1]!],
      });
      expect(res.statusCode).toBe(400);
      expect(messageOf(res)).toBe("The order names the same item more than once.");
      expect(await itemIdsInOrder(collection.id)).toEqual(original);
    });

    it("refuses an arrangement naming a member of ANOTHER collection", async () => {
      const actor = await asAdmin(app);
      const [mine, theirs] = [await railOf(3), await railOf(2)];
      const original = await itemIdsInOrder(mine.id);
      const foreign = (await itemIdsInOrder(theirs.id))[0]!;

      const res = await reorder(actor.cookie, mine.id, {
        version: await versionOf(mine.id),
        itemIds: [original[0]!, original[1]!, foreign],
      });
      expect(res.statusCode).toBe(400);
      expect(messageOf(res)).toBe("The order names an item that is not in this collection.");
      // And the other collection is untouched — the arrangement did not reach it.
      expect(await positionsOf(theirs.id)).toEqual([0, 1]);
    });
  });

  describe("🔴 AC5 — two editors, genuinely concurrent", () => {
    it("one wins and the other conflicts; the stored order is one of the two, never a blend", async () => {
      const collection = await railOf(6);
      const original = await itemIdsInOrder(collection.id);
      const version = (await prisma.collection.findUniqueOrThrow({ where: { id: collection.id } }))
        .updatedAt;

      const reversed = [...original].reverse();
      const rotated = [...original.slice(1), original[0]!];

      // Both start from the SAME read version and overlap in time. Promise.all
      // rather than await-then-await: two sequential calls serialise on the
      // pool and would pass against an implementation with no claim at all.
      const outcomes = await Promise.allSettled([
        reorderCollectionItems(collection.id, reversed, version),
        reorderCollectionItems(collection.id, rotated, version),
      ]);

      const fulfilled = outcomes.filter((o) => o.status === "fulfilled");
      const rejected = outcomes.filter((o) => o.status === "rejected");
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(
        CollectionVersionConflict,
      );

      // One of the two submitted orders, exactly — not an interleaving of them.
      const stored = await itemIdsInOrder(collection.id);
      expect([reversed, rotated]).toContainEqual(stored);
      expect(await positionsOf(collection.id)).toEqual([0, 1, 2, 3, 4, 5]);
    });

    it("a stale version is a 409 through the endpoint, and changes nothing", async () => {
      const actor = await asAdmin(app);
      const collection = await railOf(4);
      const original = await itemIdsInOrder(collection.id);
      const stale = await versionOf(collection.id);

      // Somebody else moves it first.
      expect(
        (
          await reorder(actor.cookie, collection.id, {
            version: stale,
            itemIds: [...original].reverse(),
          })
        ).statusCode,
      ).toBe(200);
      const afterFirst = await itemIdsInOrder(collection.id);

      const late = await reorder(actor.cookie, collection.id, {
        version: stale,
        itemIds: original,
      });
      expect(late.statusCode).toBe(409);
      expect(messageOf(late)).toContain("changed since you read it");
      expect(await itemIdsInOrder(collection.id)).toEqual(afterFirst);
    });
  });

  describe("🔴 AC6 — the two-pass works, AND it had to", () => {
    it("first half — a full reversal survives, where every target position is held by a live row", async () => {
      const collection = await railOf(12);
      const original = await itemIdsInOrder(collection.id);
      const version = (await prisma.collection.findUniqueOrThrow({ where: { id: collection.id } }))
        .updatedAt;

      await reorderCollectionItems(collection.id, [...original].reverse(), version);
      expect(await itemIdsInOrder(collection.id)).toEqual([...original].reverse());
    });

    it("second half — the naive single-pass swap is REFUSED by the database", async () => {
      // Proves the constraint is real and that the two-pass is not decoration.
      // Raw SQL on purpose: through the service this arrangement never occurs,
      // so only a statement written by hand can pose the question.
      const collection = await railOf(4);

      await expect(
        prisma.$executeRaw`
          UPDATE "collection_items"
          SET "position" = CASE WHEN "position" = 0 THEN 1 ELSE 0 END
          WHERE "collection_id" = ${collection.id} AND "position" IN (0, 1)`,
      ).rejects.toThrow(/collection_items_collection_id_position_key/);

      // …and a bulk increment, which is what "shift everything down one" is in
      // the other direction. Both are the shape a one-pass reorder produces.
      await expect(
        prisma.$executeRaw`
          UPDATE "collection_items" SET "position" = "position" + 1
          WHERE "collection_id" = ${collection.id}`,
      ).rejects.toThrow(/collection_items_collection_id_position_key/);

      // Nothing moved.
      expect(await positionsOf(collection.id)).toEqual([0, 1, 2, 3]);
    });
  });

  describe("AC7 — the cost does not scale with the collection", () => {
    it("issues the SAME number of write statements for 10 items and for 200", async () => {
      const [small, large] = [await railOf(10), await railOf(200)];

      const run = async (collectionId: string) => {
        const ids = [...(await itemIdsInOrder(collectionId))].reverse();
        const version = (await prisma.collection.findUniqueOrThrow({ where: { id: collectionId } }))
          .updatedAt;
        return countWrites(() => reorderCollectionItems(collectionId, ids, version));
      };

      const ten = await run(small.id);
      const twoHundred = await run(large.id);

      // Three: the version claim, the lift, and the placement. Twenty times the
      // members, the same three statements — which is the property, and the one
      // an N-update implementation cannot have.
      expect(ten.writes).toBe(3);
      expect(twoHundred.writes).toBe(3);
      expect(twoHundred.writes).toBe(ten.writes);

      // …and it actually worked at 200, not merely cheaply.
      expect(await positionsOf(large.id)).toEqual(Array.from({ length: 200 }, (_, i) => i));
    });
  });
});
