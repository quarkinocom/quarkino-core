import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { catalogIds, publishedProduct, type CatalogIds } from "./_catalog-fixtures.js";

const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => queues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { catalogFixture } = await import("../../fixtures/catalog.js");
const { baseCurrency } = await import("../../../src/services/currency/reference-data.js");
const { syncReference } = await import("../../helpers/reference.js");
const { bustCurrencyCache } = await import("../../../src/services/currency/currency.service.js");
const { runProductRankings } =
  await import("../../../src/services/catalog/product-ranking.service.js");

/** `best_selling` and `popular` (#65): the worker's figures, and the order they give the grid. */

let app: FastifyInstance;
let ids: CatalogIds;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await catalogFixture();
  await syncReference(baseCurrency);
  await bustCurrencyCache();
  ids = await catalogIds();
});

const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(Date.now() - days * DAY);

const grid = async (query: string) => {
  const res = await app.inject({ method: "GET", url: `/catalog/products?${query}` });
  expect(res.statusCode, res.body).toBe(200);
  return (res.json() as { products: { slug: string }[] }).products.map((p) => p.slug);
};

/** A product published `age` days ago, so the newest order is the test's to say. */
async function product(slug: string, age: number): Promise<string> {
  const { id } = await publishedProduct(ids, { slug });
  await prisma.entry.update({ where: { id }, data: { publishedAt: ago(age) } });
  return id;
}

let n = 0;
async function order(
  lines: [string, number][],
  data: { paidAt?: Date | null; cancelledAt?: Date; paymentStatus?: "PAID" | "REFUNDED" } = {},
) {
  n += 1;
  return prisma.order.create({
    data: {
      orderNumber: `R-${n}`,
      email: "buyer@example.com",
      subtotalCents: 1000,
      totalCents: 1000,
      netCents: 1000,
      vatCents: 0,
      paymentStatus: "PAID",
      paidAt: ago(1),
      ...data,
      lines: {
        create: lines.map(([productEntryId, quantity]) => ({
          productEntryId,
          quantity,
          title: "x",
          unitPriceCents: 1000,
        })),
      },
    },
    include: { lines: true },
  });
}
const sold = async (id: string) =>
  (await prisma.entry.findUniqueOrThrow({ where: { id } })).unitsSold;

async function favourite(
  entryId: string,
  people: number,
  status: "ACTIVE" | "DISABLED" = "ACTIVE",
) {
  for (let i = 0; i < people; i += 1) {
    n += 1;
    const user = await prisma.user.create({ data: { email: `f${n}@example.com`, status } });
    await prisma.userRelation.create({
      data: { userId: user.id, targetType: "entry", targetId: entryId, type: "favourite" },
    });
  }
}
const review = (entryId: string, rating: number, status: "APPROVED" | "PENDING" = "APPROVED") =>
  prisma.ugcPost.create({
    data: { entryId, kind: "REVIEW", rating, status, bodySource: "x", bodyHtml: "x" },
  });
async function reviews(displayActive: boolean) {
  await prisma.contentType.update({
    where: { key: "product" },
    data: {
      config: {
        ugc: { enabled: true, displayActive, rating: { enabled: true, scale: 5, required: false } },
      },
    },
  });
}

describe("GET /catalog/products — ?sort=best_selling (#65)", () => {
  it("B1 200: most units first; equal and unsold ones newest first, none left out or repeated over pages", async () => {
    const two = await product("two", 9);
    const five = await product("five", 8);
    // The newer of each pair is created first, so an order by id is not mistaken for it.
    const tieNew = await product("tie-new", 2);
    const tieOld = await product("tie-old", 7);
    await product("none-new", 1);
    await product("none-old", 6);
    await order([
      [two, 2],
      [tieOld, 1],
    ]);
    await order([[five, 3]]);
    await order([
      [five, 2],
      [tieNew, 1],
    ]);
    // Until the worker has run, nothing has sold: the newest order.
    expect((await grid("sort=best_selling"))[0]).toBe("none-new");
    expect(await runProductRankings()).toBe(4);

    const all = ["five", "two", "tie-new", "tie-old", "none-new", "none-old"];
    expect(await grid("sort=best_selling")).toEqual(all);
    const paged = [];
    for (const page of [1, 2, 3]) {
      paged.push(...(await grid(`sort=best_selling&pageSize=2&page=${page}`)));
    }
    expect(paged).toEqual(all);
    // A run that finds nothing moved writes nothing.
    expect(await runProductRankings()).toBe(0);
  });

  it("B2 only what was paid for, in the window, and kept", async () => {
    const id = await product("p", 1);
    await order([[id, 1]]);
    await order([[id, 10]], { paidAt: null });
    await order([[id, 20]], { paidAt: ago(91) });
    await order([[id, 40]], { cancelledAt: new Date() });
    await order([[id, 80]], { paymentStatus: "REFUNDED" });
    const returned = await order([[id, 5]]);
    await prisma.claimReason.upsert({
      where: { key: "changed_mind" },
      update: {},
      create: { key: "changed_mind", name: "Changed mind" },
    });
    await prisma.claimState.upsert({
      where: { key: "raised" },
      update: {},
      create: { key: "raised", name: "Raised", category: "RAISED" },
    });
    const claimed = async (outcome: "ACCEPTED" | "REJECTED", acceptedQty: number) => {
      n += 1;
      const claim = await prisma.claim.create({
        data: {
          claimNumber: `C-${n}`,
          orderId: returned.id,
          email: returned.email,
          reasonKey: "changed_mind",
          stateKey: "raised",
        },
      });
      await prisma.claimItem.create({
        data: {
          claimId: claim.id,
          orderLineId: returned.lines[0]!.id,
          requestedQty: 3,
          acceptedQty,
          outcome,
        },
      });
    };
    await claimed("ACCEPTED", 2);
    await claimed("REJECTED", 0);
    await runProductRankings();
    // 1, and 5 less the 2 that came back.
    expect(await sold(id)).toBe(4);
  });

  it("B3 the window is the setting's, and a sale that leaves it stops counting", async () => {
    const id = await product("p", 1);
    await order([[id, 3]], { paidAt: ago(20) });
    await runProductRankings();
    expect(await sold(id)).toBe(3);
    await prisma.setting.upsert({
      where: { key: "best_selling_window_days" },
      update: { value: 7 },
      create: {
        key: "best_selling_window_days",
        group: "commerce",
        label: "x",
        type: "NUMBER",
        value: 7,
      },
    });
    expect(await runProductRankings()).toBe(1);
    expect(await sold(id)).toBe(0);
  });

  it("B4 a sale on one language's page counts for the product in every language", async () => {
    const en = await product("bag", 1);
    const fa = await product("kif", 1);
    const { translationGroupId } = await prisma.entry.findUniqueOrThrow({ where: { id: en } });
    await prisma.entry.update({ where: { id: fa }, data: { translationGroupId, locale: "fa" } });
    await order([[fa, 2]]);
    await order([[en, 1]]);
    await runProductRankings();
    expect([await sold(en), await sold(fa)]).toEqual([3, 3]);
  });
});

describe("GET /catalog/products — ?sort=popular (#65)", () => {
  it("P1 200: favourites first, then the average review, then the newest", async () => {
    await reviews(true);
    const loved = await product("loved", 9);
    const good = await product("good", 8);
    const fair = await product("fair", 7);
    await product("plain-old", 6);
    await product("plain-new", 1);
    await favourite(loved, 2);
    // A closed account's favourite is not a person's.
    await favourite(fair, 3, "DISABLED");
    await review(good, 5);
    await review(good, 4);
    await review(fair, 3);
    await review(fair, 5, "PENDING");
    await runProductRankings();
    const all = ["loved", "good", "fair", "plain-new", "plain-old"];
    expect(await grid("sort=popular")).toEqual(all);
    expect([
      ...(await grid("sort=popular&pageSize=3&page=1")),
      ...(await grid("sort=popular&pageSize=3&page=2")),
    ]).toEqual(all);
  });

  it("P2 200: reviews the shop does not show do not order it", async () => {
    await reviews(false);
    const starred = await product("starred", 9);
    await product("newer", 1);
    await review(starred, 5);
    await runProductRankings();
    expect(await grid("sort=popular")).toEqual(["newer", "starred"]);
  });
});
