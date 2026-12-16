import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * The language a claim is raised in is the language it is answered in (#685).
 *
 * ## Why this test exists rather than a fix alone
 *
 * `claim.controller.ts` carried a comment asserting that the locale was
 * "resolved by the locale plugin and memoized on the request". It was not: the
 * plugin fills that memo in an `onSend` hook, which runs after the handler has
 * returned, so `request.localeCode` was `undefined` and **every claim ever
 * raised stored null**. No error, no warning — a correct-looking value that was
 * simply the fallback.
 *
 * The people it hurt are guest claimants, who have no account preference to fall
 * back on, so they were answered in the instance default about a return of their
 * own goods. So the comment gets a test: this one fails the moment the handler
 * goes back to reading a memo that nothing has filled.
 */
vi.mock("../../../src/lib/cache/locale-cache.js", () => ({
  getCachedLocaleConfig: vi.fn(async () => null),
  setCachedLocaleConfig: vi.fn(async () => {}),
  bustLocaleConfigCache: vi.fn(async () => {}),
  LOCALE_CONFIG_TTL_SECONDS: 60,
}));
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  notificationReminderQueue: { add: vi.fn(), upsertJobScheduler: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
  scheduleNotificationReminders: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedClaimWorkflowForTest, seedOrderWorkflowForTest } =
  await import("../../helpers/db.js");
const { makeFiscalOrder, seedSellerIdentity } = await import("../../helpers/fiscal.js");
const { asUser } = await import("../../helpers/actors.js");

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());

beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  await seedClaimWorkflowForTest();
  await seedSellerIdentity();
  vi.clearAllMocks();
});

/** A delivered order this actor may raise a claim against. */
async function deliveredOrderFor(userId: string, email: string) {
  const order = await makeFiscalOrder({
    number: "ORD-L001",
    userId,
    email,
    lines: [
      {
        title: "Piece",
        reference: "P-0",
        unitPriceMinor: 122_00,
        netMinor: 100_00,
        taxMinor: 22_00,
      },
    ],
  });
  await prisma.order.update({ where: { id: order.id }, data: { stateKey: "delivered" } });
  await prisma.orderEvent.create({
    data: { orderId: order.id, type: "delivered", createdAt: new Date() },
  });
  return prisma.order.findUniqueOrThrow({ where: { id: order.id }, include: { lines: true } });
}

describe("POST /me/orders/{id}/claims — 🔒 a claim keeps the language it was raised in (#685)", () => {
  it("stores the NEGOTIATED locale, not an unfilled memo", async () => {
    const actor = await asUser(app);
    const order = await deliveredOrderFor(actor.id, actor.email);

    const res = await app.inject({
      method: "POST",
      url: `/me/orders/${order.id}/claims`,
      headers: { cookie: actor.cookie, "accept-language": "fa-IR,fa;q=0.9,en;q=0.5" },
      payload: {
        reasonKey: "withdrawal",
        items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
      },
    });

    expect(res.statusCode).toBe(201);
    const claim = await prisma.claim.findFirstOrThrow({ where: { orderId: order.id } });
    // `fa`, and never null: a stored null is exactly what the bug looked like,
    // and it is indistinguishable from "this shop only speaks one language"
    // until somebody reads the row.
    expect(claim.locale).toBe("fa");
  });

  it("answers a claim raised with no preference in the instance default", async () => {
    const actor = await asUser(app);
    const order = await deliveredOrderFor(actor.id, actor.email);

    const res = await app.inject({
      method: "POST",
      url: `/me/orders/${order.id}/claims`,
      headers: { cookie: actor.cookie },
      payload: {
        reasonKey: "withdrawal",
        items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
      },
    });

    expect(res.statusCode).toBe(201);
    const claim = await prisma.claim.findFirstOrThrow({ where: { orderId: order.id } });
    // The pair is what pins it: a resolver that always answered `fa` would pass
    // the test above and fail this one.
    expect(claim.locale).toBe("en");
  });
});
