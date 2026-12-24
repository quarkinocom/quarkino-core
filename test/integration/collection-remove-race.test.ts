import { afterAll, beforeEach, describe, expect, it } from "vitest";

const { prisma, resetDatabase } = await import("../helpers/db.js");
// A member's removal states content.collection.changed, and the event catalogue is the
// modules': this file calls the repository with no app, so it composes them (M76 D76.4).
const { composeFirstParty } = await import("../helpers/composition.js");
await composeFirstParty();
const { removeCollectionItem } =
  await import("../../src/repositories/content/collection.repository.js");

/**
 * F-435 — a removal beside a reorder.
 *
 * The removal used the position the caller read BEFORE its transaction, so a
 * reorder that committed in between made it close a gap at a place the member no
 * longer occupied. The reorder is held here, mid-transaction, with its row
 * locks, while the removal starts from a stale item; then it commits. The
 * removal has to read the position it finds AFTER the lock, not the one it was
 * handed.
 */
describe("removing a collection member beside a reorder", () => {
  beforeEach(async () => {
    await resetDatabase();
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("🔴 F-435: closes the gap where the member is now, not where it was read", async () => {
    const type = await prisma.contentType.create({
      data: { key: "ct-race", name: "CT", kind: "COLLECTION" },
    });
    const entries: Awaited<ReturnType<typeof prisma.entry.create>>[] = [];
    for (const name of ["a", "b", "c", "d"]) {
      entries.push(
        await prisma.entry.create({
          data: { contentTypeId: type.id, title: name, slug: name, data: {} },
        }),
      );
    }
    const collection = await prisma.collection.create({ data: { key: "rail", title: "Rail" } });
    await prisma.collectionItem.createMany({
      data: entries.map((e, position) => ({
        collectionId: collection.id,
        position,
        entryId: e.id,
      })),
    });
    // What the caller read before the reorder: B at position 1.
    const stale = await prisma.collectionItem.findFirstOrThrow({
      where: { collectionId: collection.id, entryId: entries[1]!.id },
    });
    expect(stale.position).toBe(1);

    let releaseReorder!: () => void;
    const hold = new Promise<void>((resolve) => (releaseReorder = resolve));
    let reorderHolds!: () => void;
    const holding = new Promise<void>((resolve) => (reorderHolds = resolve));

    // The reorder: lock the collection as its version claim does, move B to the
    // front (B0 A1 C2 D3), and hold the transaction open.
    const reorder = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "collections" WHERE "id" = ${collection.id} FOR UPDATE`;
      await tx.$executeRaw`UPDATE "collection_items" SET "position" = "position" + 10 WHERE "collection_id" = ${collection.id}`;
      const order = [entries[1]!, entries[0]!, entries[2]!, entries[3]!];
      for (const [index, e] of order.entries()) {
        await tx.$executeRaw`UPDATE "collection_items" SET "position" = ${index} WHERE "collection_id" = ${collection.id} AND "entry_id" = ${e.id}`;
      }
      reorderHolds();
      await hold;
    });
    await holding;

    let removed = false;
    const removal = removeCollectionItem(stale).then(() => {
      removed = true;
    });
    // The removal cannot finish while the reorder holds the collection.
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(removed, "the removal waits for the reorder").toBe(false);

    releaseReorder();
    await reorder;
    await removal;

    const rows = await prisma.collectionItem.findMany({
      where: { collectionId: collection.id },
      orderBy: { position: "asc" },
    });
    expect(rows.map((r) => r.position)).toEqual([0, 1, 2]);
    expect(rows.map((r) => r.entryId)).toEqual([entries[0]!.id, entries[2]!.id, entries[3]!.id]);
  });
});
