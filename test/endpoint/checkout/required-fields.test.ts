import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectFieldValidationError } from "../../helpers/contract.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { seedShop, setSetting, guestCartWith, ADDRESS } = await import("./_fixtures.js");
const { bustSaleRules } = await import("../../../src/services/commerce/sale-rules/resolve.js");
type Shop = Awaited<ReturnType<typeof seedShop>>;

/**
 * A family name is the shop's to require, at checkout (`customer_required_fields`).
 *
 * The address book takes an address without a `lastName`: a person may go by one
 * name. A shop that needs one says so with the sale rule, and it is checkout that
 * asks, naming `last_name` in `details.fields`, whichever address the buyer sends.
 */
describe("POST /checkout/ — a lastName only where the shop requires one", () => {
  let app: FastifyInstance;
  let shop: Shop;
  let ip = 0;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    vi.clearAllMocks();
    shop = await seedShop();
    await setSetting("checkout_guest_enabled", true);
  });

  async function requireFields(fields: string[]) {
    await prisma.contentType.update({
      where: { key: "product" },
      data: { config: { sale: { enabled: true, values: { customer_required_fields: fields } } } },
    });
    await bustSaleRules();
  }

  const checkout = (cookie: string, address: Record<string, unknown>) =>
    app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie },
      remoteAddress: `198.51.100.${++ip}`,
      payload: {
        shippingMethodId: shop.homeMethodId,
        address,
        email: "one-name@example.com",
        consentAccepted: true,
      },
    });

  it("S1 201 — no rule: an address with a first name only is an order", async () => {
    const { cookie } = await guestCartWith(app, "one-name");
    const res = await checkout(cookie, { ...ADDRESS, firstName: "Sara" });
    expect(res.statusCode, res.body).toBe(201);
  });

  it("S2 422 — the shop requires last_name: the same address is refused, naming it", async () => {
    const { cookie } = await guestCartWith(app, "two-names");
    await requireFields(["last_name"]);
    expectFieldValidationError(
      await checkout(cookie, { ...ADDRESS, firstName: "Sara" }),
      "last_name",
    );
    expect(await prisma.order.count()).toBe(0);

    const named = await checkout(cookie, { ...ADDRESS, firstName: "Sara", lastName: "Ahmadi" });
    expect(named.statusCode, named.body).toBe(201);
  });
});
