import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import type { FastifyInstance } from "fastify";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => notifyMock);

const { buildApp } = await import("../../../src/app.js");
const { bustCurrencyCache } = await import("../../../src/services/currency/currency.service.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { createOrder } = await import("../../../src/repositories/order/order.repository.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");

/** Round 2 of money recorded at the desk (F-639). */
let app: FastifyInstance;
let cookie: string;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  vi.clearAllMocks();
  cookie = (await asAdmin(app)).cookie;
});

const makeOrder = () =>
  createOrder({
    organizationId: ROOT_ORGANIZATION_ID,
    userId: null,
    email: "buyer@example.test",
    subtotalCents: 10000,
    discountCents: 0,
    shippingCents: 0,
    totalCents: 10000,
    netCents: 8197,
    vatCents: 1803,
    shippingVatInclusive: true,
    giftPackaging: false,
    deliveryType: "HOME_DELIVERY",
    lines: [{ title: "Bag", reference: "REF-1", unitPriceCents: 10000 }],
  });

const record = (
  orderId: string,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
) =>
  app.inject({
    method: "POST",
    url: `/admin/orders/${orderId}/payments`,
    headers: { cookie, ...headers },
    payload: body,
  });

describe("POST /admin/orders/{id}/payments — F-639: an order with nothing owed is not payable", () => {
  it("🔴 paying a fully paid order answers checkout.order_not_payable, and a larger amount than owed still 422s", async () => {
    const order = await makeOrder();
    expect((await record(order.id, { amountCents: 10000, method: "cash" })).statusCode).toBe(201);
    const again = await record(order.id, { amountCents: 100, method: "cash" });
    expect(expectError(again, 409, "CONFLICT").key).toBe("checkout.order_not_payable");
    expect(await prisma.paymentTransaction.count()).toBe(1);

    const other = await makeOrder();
    const over = await record(other.id, { amountCents: 10001, method: "cash" });
    expect(expectError(over, 422, "VALIDATION_FAILED").key).toBe("order_desk.payment_exceeds_owed");
  });
});

describe("an amount in a refusal", () => {
  it("🔴 is money in the reader's language: its currency, its decimals, their digits", async () => {
    await prisma.currency.upsert({
      where: { code: "EUR" },
      update: {},
      create: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2 },
    });
    await bustCurrencyCache();
    const order = await makeOrder();
    const over = async (language: string) =>
      (
        await record(
          order.id,
          { amountCents: 10001, method: "cash" },
          { "accept-language": language },
        )
      ).json().error;
    expect((await over("en")).message).toContain("the €100.00 still owed");
    const persian = await over("fa");
    expect(persian.message).toContain("€۱۰۰٫۰۰");
    expect(JSON.stringify(persian.details)).toContain("€۱۰۰٫۰۰");
  });
});
