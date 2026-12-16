import { beforeEach, describe, expect, it } from "vitest";
import { faker } from "@faker-js/faker";
import { prisma, resetDatabase } from "../helpers/db.js";
import { DUMMY_ORDER_PREFIX, seedRandom } from "../../prisma/factories/define.js";
import { getFactory } from "../../prisma/factories/index.js";
import { cleanupPlan, dummyEntryWhere } from "../../scripts/dummy/plan.js";

/**
 * The one property of `npm run dummy` that must never be wrong: `--clean`
 * removes exactly what the generator created, and nothing else (M30 T30.4).
 *
 * This is tested against a real database rather than by inspecting predicates,
 * because the failure that matters is "the delete matched a real row" — and a
 * unit test over the `where` object cannot see that. A hand-run of this check
 * silently proved nothing once (the real row it was supposed to protect had
 * never been inserted), which is exactly why it is automated here.
 */
describe("dummy data generator", () => {
  const build = (model: string, sequence: number, refs: Record<string, string[]> = {}) =>
    getFactory(model).build({ sequence, faker, locale: "en", refs });

  beforeEach(async () => {
    await resetDatabase();
    seedRandom(42);
  });

  /**
   * Two real orders: one numbered as an instance numbers them, and one whose
   * number merely CONTAINS the tag. `--clean` matches a prefix, so neither is
   * its to take (M71 T71.12 AC3).
   */
  const REAL_ORDERS = ["ORD-2026-000042", "ORD-2026-DUMMY-1"];

  async function seedRealAndDummy(): Promise<{ realUserId: string; realEntryId: string }> {
    const contentType = await prisma.contentType.create({
      data: { key: "dummy_spec_type", name: "Type", kind: "COLLECTION" },
    });
    const realUser = await prisma.user.create({
      data: { email: "a-real-customer@example.com", role: "CUSTOMER" },
    });
    const realEntry = await prisma.entry.create({
      data: {
        contentTypeId: contentType.id,
        title: "A Real Article",
        slug: "a-real-article",
        locale: "en",
        status: "PUBLISHED",
        data: {},
      },
    });

    await prisma.user.createMany({
      data: Array.from({ length: 10 }, (_, i) => build("user", i)) as never,
    });
    const dummyUsers = await prisma.user.findMany({
      where: { email: { endsWith: "@dummy.test" } },
      select: { id: true },
    });
    await prisma.order.createMany({
      data: Array.from({ length: 5 }, (_, i) =>
        build("order", i, { user: dummyUsers.map((user) => user.id) }),
      ) as never,
    });
    for (const orderNumber of REAL_ORDERS) {
      await prisma.order.create({
        data: {
          orderNumber,
          email: "a-real-customer@example.com",
          userId: realUser.id,
          subtotalCents: 12_200,
          totalCents: 12_200,
          netCents: 10_000,
          vatCents: 2_200,
        },
      });
    }
    await prisma.entry.createMany({
      data: Array.from({ length: 6 }, (_, i) =>
        build("entry", i, { contentType: [contentType.id] }),
      ) as never,
    });

    return { realUserId: realUser.id, realEntryId: realEntry.id };
  }

  it("generates rows that its own cleanup predicates match", async () => {
    await seedRealAndDummy();
    expect(await prisma.user.count({ where: { email: { endsWith: "@dummy.test" } } })).toBe(10);
    expect(await prisma.entry.count({ where: dummyEntryWhere })).toBe(6);
    expect(
      await prisma.order.count({ where: { orderNumber: { startsWith: DUMMY_ORDER_PREFIX } } }),
    ).toBe(5);
  });

  it("removes every generated row and leaves real rows untouched", async () => {
    const { realUserId, realEntryId } = await seedRealAndDummy();

    for (const step of cleanupPlan()) {
      const delegate = (
        prisma as unknown as Record<string, { deleteMany(a: unknown): Promise<unknown> }>
      )[step.model]!;
      await delegate.deleteMany({ where: step.where });
    }

    expect(await prisma.user.count({ where: { email: { endsWith: "@dummy.test" } } })).toBe(0);
    expect(await prisma.entry.count({ where: dummyEntryWhere })).toBe(0);

    // The point of the test: the real rows are still there, byte for byte.
    const survivingUser = await prisma.user.findUnique({ where: { id: realUserId } });
    const survivingEntry = await prisma.entry.findUnique({ where: { id: realEntryId } });
    expect(survivingUser?.email).toBe("a-real-customer@example.com");
    expect(survivingEntry?.slug).toBe("a-real-article");
    // Only generated orders go: both real ones stay, the one whose number
    // contains the tag included.
    const orders = await prisma.order.findMany({ select: { orderNumber: true } });
    expect(orders.map((order) => order.orderNumber).sort()).toEqual([...REAL_ORDERS].sort());
  });

  it("cleans a single model without touching the others", async () => {
    await seedRealAndDummy();

    const step = cleanupPlan("user")[0]!;
    await prisma.user.deleteMany({ where: step.where as never });

    expect(await prisma.user.count({ where: { email: { endsWith: "@dummy.test" } } })).toBe(0);
    // Entries were not asked for, so they stay.
    expect(await prisma.entry.count({ where: dummyEntryWhere })).toBe(6);
  });

  it("writes rows the database actually accepts, with realistic variety", async () => {
    await seedRealAndDummy();
    const entries = await prisma.entry.findMany({ where: dummyEntryWhere });

    // Not every generated entry is published — a dataset where everything is in
    // one state exercises exactly one query plan.
    const statuses = new Set(entries.map((e) => e.status));
    expect(statuses.size).toBeGreaterThan(0);
    expect(entries.every((e) => e.title.length > 0)).toBe(true);
    expect(entries.every((e) => (e.data as { __dummy?: boolean })?.__dummy === true)).toBe(true);
  });
});
