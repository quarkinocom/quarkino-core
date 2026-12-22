import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Job } from "bullmq";
import type { FastifyInstance } from "fastify";

/**
 * The back-in-stock waitlist, through the paths that feed it (#1278).
 *
 * T38.6a shipped the rule, as many people as there is stock and oldest first,
 * and `stock-waitlist.test.ts` holds the rule to it by calling the service.
 * Nothing else called it: no restock told anybody, no schedule noticed a
 * lapsed claim, and a waiter who bought stayed on the list. So a customer who
 * joined was never told. This file goes through what a running instance does
 * instead: a customer joins over HTTP, stock comes back through the ledger or
 * a released hold, commerce's sweep runs, and a delivery is written;
 * and an order settles and takes its buyer off the list.
 *
 * The sweep is the path, not a backstop to one. A restock happens inside the
 * transaction of whatever caused it (a delivery, a cancelled order, a returned
 * claim, an import, a released hold), and the sweep reads what committed: a
 * restock that rolled back is never announced, and no writer has to remember
 * the waitlist, which is the omission this issue is.
 */

const queues = vi.hoisted(() => ({
  notificationDeliveryQueue: { add: vi.fn() },
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => queues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { syncNotificationEvents } = await import("../../src/services/notifications/events/sync.js");
const { ensureImplicitUnit } =
  await import("../../src/repositories/catalog/product-unit.repository.js");
const { recordMovement } = await import("../../src/services/inventory/ledger.js");
const { reserveProduct, releaseProduct, restockSoldProduct } =
  await import("../../src/repositories/cart/reservation.repository.js");
const { processReservationRelease } =
  await import("../../src/lib/queue/workers/reservation-release.worker.js");
const { transitionOrder } = await import("../../src/services/order/workflow/transition.service.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");
const { MODULES } = await import("../../src/modules/index.js");

const EVENT = "inventory.back_in_stock";

let app: FastifyInstance;
let productTypeId: string;
let seq = 0;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await resetDatabase();
});
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  await syncNotificationEvents(prisma);
  await prisma.notificationChannel.create({
    data: {
      name: "SMTP",
      type: "EMAIL_SMTP",
      isActive: true,
      isDefault: true,
      config: {
        host: "smtp.test",
        port: 587,
        user: "u",
        password: encryptSecret("p"),
        fromEmail: "no-reply@example.test",
      },
    },
  });
  productTypeId = (
    await prisma.contentType.create({
      data: { key: "product", name: "Product", kind: "COLLECTION" },
    })
  ).id;
});

/** A published product and its implicit unit: one piece, in stock. */
async function product(slug: string) {
  seq += 1;
  const entry = await prisma.entry.create({
    data: {
      contentTypeId: productTypeId,
      title: `The ${slug}`,
      slug: `${slug}-${seq}`,
      locale: "en",
      status: "PUBLISHED",
      data: { availability: "in_stock", price_cents: 1000, reference: `${slug}-${seq}` },
    },
  });
  const unit = await ensureImplicitUnit(entry.id);
  return { entryId: entry.id, unitId: unit.id };
}

/** A unit that counts its stock, at `quantity`. */
async function counted(slug: string, quantity: number, stopSellThreshold: number | null = null) {
  const made = await product(slug);
  // Out through the ledger, so the figure and the movements agree.
  await prisma.$transaction((tx) =>
    recordMovement(tx, {
      productUnitId: made.unitId,
      quantity: -1,
      kind: "adjustment",
      reasonKey: "reconciliation",
    }),
  );
  await prisma.productUnit.update({
    where: { id: made.unitId },
    data: { tracksQuantity: true, stopSellThreshold },
  });
  if (quantity > 0) await deliver(made.unitId, quantity);
  return made;
}

const deliver = (productUnitId: string, quantity: number) =>
  prisma.$transaction((tx) =>
    recordMovement(tx, { productUnitId, quantity, kind: "stock_in", reasonKey: "delivery" }),
  );

const join = async (productUnitId: string, email: string) => {
  const res = await app.inject({
    method: "POST",
    url: "/inventory/waitlist",
    payload: { productUnitId, email, consent: true },
  });
  expect(res.statusCode).toBe(202);
};

/** One run of the schedule, as commerce's stock-clock worker receives it. */
const sweep = () =>
  processReservationRelease({
    name: "waitlist-sweep",
    repeatJobKey: "waitlist-sweep",
    queueName: "reservation-release",
    data: {},
  } as unknown as Job);

const told = async () =>
  (
    await prisma.notificationDelivery.findMany({
      where: { eventKey: EVENT, status: "QUEUED" },
      orderBy: { createdAt: "asc" },
      select: { recipient: true },
    })
  ).map((row) => row.recipient);

describe("stock that comes back reaches the people waiting for it", () => {
  it("tells the waiter at the next sweep after a delivery is recorded", async () => {
    const { unitId } = await counted("scarf", 0);
    await join(unitId, "waiting@example.test");

    await sweep();
    expect(await told()).toEqual([]);

    await deliver(unitId, 2);
    await sweep();
    expect(await told()).toEqual(["waiting@example.test"]);

    // And once: the next sweep finds nobody left to tell about this restock.
    await sweep();
    expect(await told()).toEqual(["waiting@example.test"]);
  });

  it("does not announce a piece a cart holds, and announces it when the hold is released", async () => {
    const { entryId, unitId } = await product("bag");
    expect(await reserveProduct(entryId, null, new Date(Date.now() + 3_600_000))).not.toBeNull();
    await join(unitId, "next@example.test");

    // One piece, and somebody's cart has it: telling the waiter now sends them
    // to a product they cannot buy.
    await sweep();
    expect(await told()).toEqual([]);

    // The hold lapses. No stock moved, and the piece is for sale again.
    expect(await releaseProduct(entryId)).toBe(true);
    await sweep();
    expect(await told()).toEqual(["next@example.test"]);
  });

  it("counts only the stock above the stop-sell threshold as for sale", async () => {
    const { unitId } = await counted("mug", 2, 2);
    await join(unitId, "first@example.test");
    await join(unitId, "second@example.test");

    // Two in the stockroom, and the shop stops selling at two.
    await sweep();
    expect(await told()).toEqual([]);

    await deliver(unitId, 1);
    await sweep();
    expect(await told()).toEqual(["first@example.test"]);
  });
});

describe("a product page can join its product's list", () => {
  it("joins by the product's id, onto its own unit, and is told like anyone else", async () => {
    // No public response carries a unit id: the page has the product's.
    const { entryId, unitId } = await product("hat");
    await prisma.$transaction((tx) =>
      recordMovement(tx, {
        productUnitId: unitId,
        quantity: -1,
        kind: "adjustment",
        reasonKey: "reconciliation",
      }),
    );
    const res = await app.inject({
      method: "POST",
      url: "/inventory/waitlist",
      payload: { productEntryId: entryId, email: "page@example.test", consent: true },
    });
    expect(res.statusCode).toBe(202);
    expect(
      await prisma.stockWaitlistEntry.findMany({ select: { productUnitId: true, email: true } }),
    ).toEqual([{ productUnitId: unitId, email: "page@example.test" }]);

    await deliver(unitId, 1);
    await sweep();
    expect(await told()).toEqual(["page@example.test"]);
  });
});

describe("a waiter who buys leaves the list", () => {
  it("is taken off when the order that bought the piece settles, and not told again", async () => {
    await seedOrderWorkflowForTest();
    const { entryId, unitId } = await product("coat");
    await join(unitId, "Buyer@Example.test");
    await join(unitId, "later@example.test");

    const order = await prisma.order.create({
      data: {
        organizationId: ROOT_ORGANIZATION_ID,
        orderNumber: "WAIT-1",
        // The address as the buyer typed it at checkout, in another case.
        email: "buyer@example.TEST",
        stateKey: "pending_payment",
        currency: "EUR",
        subtotalCents: 1000,
        totalCents: 1000,
        netCents: 820,
        vatCents: 180,
        lines: {
          create: [
            { productEntryId: entryId, productUnitId: unitId, title: "Coat", unitPriceCents: 1000 },
          ],
        },
      },
    });
    await transitionOrder(order.id, "paid", { kind: "system", reason: "test" });

    const rows = await prisma.stockWaitlistEntry.findMany({
      where: { productUnitId: unitId },
      orderBy: { email: "asc" },
      select: { email: true, purchasedAt: true },
    });
    expect(rows.map((row) => [row.email, row.purchasedAt !== null])).toEqual([
      ["buyer@example.test", true],
      ["later@example.test", false],
    ]);

    // The sale is undone before dispatch and the piece is back: the next in
    // line is told, and the buyer, who knows, is not.
    expect(await restockSoldProduct(entryId)).toBe(true);
    await sweep();
    expect(await told()).toEqual(["later@example.test"]);
  });
});

describe("a waiter who leaves and comes back, and the mail they get", () => {
  /** The rendered mails handed to the delivery queue, oldest first. */
  const mails = () =>
    queues.notificationDeliveryQueue.add.mock.calls.map((call) => JSON.stringify(call[1]));
  const hrefsOf = (mail: string) =>
    [...mail.matchAll(/href=\\"([^"\\]*)\\"/g)].map((match) => match[1]!);

  it("🔴 is told again after leaving and rejoining (F-218)", async () => {
    const { unitId } = await counted("glove", 0);
    await join(unitId, "again@example.test");
    await deliver(unitId, 1);
    await sweep();
    expect(await told()).toEqual(["again@example.test"]);

    // They leave, the piece is still there, and they ask again: rejoining
    // clears the earlier notification on purpose, so they are owed a mail.
    const row = await prisma.stockWaitlistEntry.findFirstOrThrow({
      where: { email: "again@example.test" },
    });
    const left = await app.inject({
      method: "POST",
      url: `/inventory/waitlist/unsubscribe/${row.unsubscribeToken}`,
    });
    expect(left.statusCode).toBe(200);
    await join(unitId, "again@example.test");
    await sweep();

    expect(await told(), "a second mail, not the first one's key").toEqual([
      "again@example.test",
      "again@example.test",
    ]);
  });

  it("🔴 links to the shop and to leaving the list by absolute addresses that work (F-219)", async () => {
    const { unitId } = await counted("mitten", 0);
    await join(unitId, "links@example.test");
    await deliver(unitId, 1);
    await sweep();

    const [mail] = mails();
    expect(mail, "the premise: the back-in-stock mail was rendered").toContain("is back in stock");
    const hrefs = hrefsOf(mail!);
    expect(hrefs.length, hrefs.join(" ")).toBeGreaterThanOrEqual(2);
    for (const href of hrefs) {
      expect(href, "a mail is read away from the site: a link needs its host").toMatch(
        /^https?:\/\/[^/]+/,
      );
    }

    // The way off the list is the API's own route, confirmed by POST.
    const row = await prisma.stockWaitlistEntry.findFirstOrThrow({
      where: { email: "links@example.test" },
    });
    const leave = hrefs.find((href) => href.includes(row.unsubscribeToken));
    expect(leave, "a link carries the token").toBeDefined();
    // Following the link only shows what leaving would do (F-454); the page it
    // opens confirms with a POST of the same path.
    const followed = await app.inject({ method: "GET", url: new URL(leave!).pathname });
    expect(followed.statusCode).toBe(200);
    expect(
      (await prisma.stockWaitlistEntry.findFirstOrThrow({ where: { id: row.id } })).unsubscribedAt,
    ).toBeNull();
    const confirmed = await app.inject({ method: "POST", url: new URL(leave!).pathname });
    expect(confirmed.statusCode).toBe(200);
    const after = await prisma.stockWaitlistEntry.findFirstOrThrow({ where: { id: row.id } });
    expect(after.unsubscribedAt).not.toBeNull();
  });
});

describe("the sweep is a schedule of the module that sells the stock", () => {
  it("runs on commerce's schedule, stopped by the catalogue's switch", () => {
    const schedule = MODULES.units
      .flatMap((unit) => unit.schedules.map((entry) => ({ owner: unit.id, ...entry })))
      .find((entry) => entry.key === "waitlist-sweep");
    expect(schedule).toMatchObject({
      owner: "commerce",
      queue: "reservation-release",
      feature: "catalog",
    });
  });
});
