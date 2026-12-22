import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const notifyMock = vi.hoisted(() => ({
  notify: vi.fn<(event: string, payload: Record<string, string>) => Promise<void>>(
    async () => undefined,
  ),
}));
vi.mock("../../src/services/notifications/notify.js", () => notifyMock);

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { ensureImplicitUnit } =
  await import("../../src/repositories/catalog/product-unit.repository.js");
const { joinWaitlist, notifyWaitlistForUnit, runWaitlistSweep } =
  await import("../../src/services/inventory/waitlist.js");

/** Round 2 of the waitlist (F-451, F-452): who is told, and what a double press does. */
describe("the back-in-stock waitlist, round 2 (F-451, F-452)", () => {
  let productTypeId: string;

  beforeAll(async () => {
    await resetDatabase();
  });
  afterAll(async () => undefined);

  beforeEach(async () => {
    await resetDatabase();
    notifyMock.notify.mockClear();
    const type =
      (await prisma.contentType.findUnique({ where: { key: "product" } })) ??
      (await prisma.contentType.create({
        data: { key: "product", name: "Product", kind: "COLLECTION" },
      }));
    productTypeId = type.id;
  });

  async function stocked(slug: string, status: "PUBLISHED" | "DRAFT" = "PUBLISHED") {
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: productTypeId,
        title: `The ${slug}`,
        slug,
        locale: "en",
        status,
        data: { availability: "in_stock", price_cents: 1000, reference: slug.toUpperCase() },
      },
    });
    const unit = await ensureImplicitUnit(entry.id);
    await prisma.productUnit.update({
      where: { id: unit.id },
      data: { tracksQuantity: true, quantity: 5 },
    });
    return { entryId: entry.id, unitId: unit.id };
  }

  async function waiter(unitId: string, email = "w@example.com") {
    await prisma.stockWaitlistEntry.create({
      data: { productUnitId: unitId, email, unsubscribeToken: `tok-${email}` },
    });
  }

  it("🔴 F-451: a retired unit is not offered, by the sweep or by the unit's own pass", async () => {
    const { unitId } = await stocked("retired-one");
    await waiter(unitId);
    await prisma.productUnit.update({ where: { id: unitId }, data: { retiredAt: new Date() } });
    expect(await runWaitlistSweep()).toBe(0);
    expect(await notifyWaitlistForUnit(unitId)).toBe(0);
    expect(notifyMock.notify).not.toHaveBeenCalled();
    expect(
      (await prisma.stockWaitlistEntry.findFirstOrThrow({ where: { productUnitId: unitId } }))
        .notifiedAt,
    ).toBeNull();
  });

  it("🔴 F-451: an unpublished or deleted product is not offered", async () => {
    const draft = await stocked("draft-one", "DRAFT");
    const gone = await stocked("gone-one");
    await prisma.entry.update({ where: { id: gone.entryId }, data: { deletedAt: new Date() } });
    const live = await stocked("live-one");
    await waiter(draft.unitId, "a@example.com");
    await waiter(gone.unitId, "b@example.com");
    await waiter(live.unitId, "c@example.com");
    expect(await runWaitlistSweep()).toBe(1);
    expect(notifyMock.notify).toHaveBeenCalledTimes(1);
    expect(await notifyWaitlistForUnit(draft.unitId)).toBe(0);
    expect(await notifyWaitlistForUnit(gone.unitId)).toBe(0);
  });

  it("🔴 F-452: a double press answers as joined both times and leaves one row", async () => {
    const { unitId } = await stocked("double-press");
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, () =>
        joinWaitlist({ productUnitId: unitId, email: "x@example.com" }),
      ),
    );
    expect(results.map((r) => r.status)).toEqual(Array(8).fill("fulfilled"));
    expect(await prisma.stockWaitlistEntry.count({ where: { productUnitId: unitId } })).toBe(1);
  });
});
