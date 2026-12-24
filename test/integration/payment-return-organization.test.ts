import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { seedShop, setSetting, guestCheckout } = await import("../endpoint/checkout/_fixtures.js");
const { STOREFRONT_URL_KEY } = await import("../../src/services/settings/storefront-url.js");
const { returnDestination } = await import("../../src/services/payments/payment-return.service.js");

/**
 * #242: a buyer back from a gateway goes to the storefront of the organisation
 * the paid order belongs to, not to the instance's.
 *
 * The order here is PAID, as it is on the return that matters: the kind's
 * `describe` answers null once nothing is owed, so the organisation is asked
 * of the kind's `organizationOf`, which answers whatever the order's state.
 */
describe("returnDestination — the organisation's storefront (#242)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    await prisma.setting.upsert({
      where: { key: STOREFRONT_URL_KEY },
      update: { value: "https://instance.example" as never },
      create: {
        key: STOREFRONT_URL_KEY,
        group: "seo",
        label: "Storefront URL",
        type: "URL",
        value: "https://instance.example" as never,
      },
    });
  });

  /** A paid order, its confirmed attempt, and the organisation it is moved to (if any). */
  async function paidOrder(organization: "own" | "root") {
    const shop = await seedShop();
    await setSetting("checkout_guest_enabled", true);
    const { orderId, response } = await guestCheckout(app, shop, `org-${organization}`);
    expect(response.statusCode, response.body.slice(0, 300)).toBe(201);
    let organizationId: string | null = null;
    if (organization === "own") {
      const beta = await prisma.organization.create({ data: { key: "beta", name: "Beta" } });
      organizationId = beta.id;
      await prisma.organizationSetting.create({
        data: { organizationId, key: STOREFRONT_URL_KEY, value: "https://beta.example" },
      });
    }
    const order = await prisma.order.update({
      where: { id: orderId },
      data: { paymentStatus: "PAID", ...(organizationId ? { organizationId } : {}) },
    });
    const transaction = await prisma.paymentTransaction.create({
      data: {
        providerKey: "zibal",
        direction: "IN",
        amountMinor: order.totalCents,
        currencyCode: order.currency,
        relatedType: "order",
        relatedId: order.id,
        status: "CONFIRMED",
        trackingCode: `PAY-2026-${organization === "own" ? "000001" : "000002"}`,
      },
    });
    return { order, transaction };
  }

  it("O1 a paid order of a second organisation returns its buyer to that organisation's storefront", async () => {
    const { transaction } = await paidOrder("own");
    const destination = new URL(await returnDestination({ status: "confirmed", transaction }));
    expect(destination.origin).toBe("https://beta.example");
    expect(destination.pathname).toBe("/payments/result");
    expect(destination.searchParams.get("payment")).toBe(transaction.id);
    expect(destination.searchParams.get("status")).toBe("paid");
  });

  it("O2 an order of the root organisation returns to the instance's storefront, as before", async () => {
    const { transaction } = await paidOrder("root");
    const destination = new URL(await returnDestination({ status: "confirmed", transaction }));
    expect(destination.origin).toBe("https://instance.example");
  });

  it("O4 the start of an order's payment checks the order's organisation's list, not the instance's", async () => {
    const shop = await seedShop();
    await setSetting("checkout_guest_enabled", true);
    const { orderId, cookie, response } = await guestCheckout(app, shop, "org-start");
    expect(response.statusCode, response.body.slice(0, 300)).toBe(201);
    const beta = await prisma.organization.create({ data: { key: "beta", name: "Beta" } });
    await prisma.organizationSetting.create({
      data: { organizationId: beta.id, key: STOREFRONT_URL_KEY, value: "https://beta.example" },
    });
    await prisma.order.update({ where: { id: orderId }, data: { organizationId: beta.id } });

    const pay = (returnUrl: string) =>
      app.inject({
        method: "POST",
        url: `/checkout/${orderId}/pay`,
        headers: { cookie },
        payload: { returnUrl },
      });
    // The instance's storefront is not this shop's: refused before any attempt.
    const refused = await pay("https://instance.example/orders/done");
    expect(refused.statusCode, refused.body.slice(0, 300)).toBe(422);
    expect((refused.json() as { error: { key: string } }).error.key).toBe(
      "payments.return_url_not_allowed",
    );
    expect(await prisma.paymentTransaction.count()).toBe(0);
    // Its own is past the check (what the gateway then answers is not this test's).
    const own = await pay("https://beta.example/orders/done");
    expect((own.json() as { error?: { key: string } }).error?.key).not.toBe(
      "payments.return_url_not_allowed",
    );
  });

  it("O3 a return that names no attempt of ours goes to the instance's result page", async () => {
    const destination = new URL(await returnDestination({ status: "failed", transaction: null }));
    expect(destination.origin).toBe("https://instance.example");
    expect(destination.searchParams.get("status")).toBe("failed");
  });
});
