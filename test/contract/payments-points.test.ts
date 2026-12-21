import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/lib/queue/queues.js", async () =>
  (await import("../helpers/queue-mocks.js")).makeQueueMocks(),
);
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  notify: notifyMock.notify,
}));

const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { runInComposition } = await import("../../src/modules/composed.js");
const { composeSelection } = await import("../../src/modules/locales-unit.js");
const { selectModules } = await import("../../src/modules/selection.js");
const { extensionPointCatalogue } = await import("../../src/modules/extension-points.js");
const { PAYMENTS_UNRECORDED_GATEWAY_EVENT } =
  await import("../../src/modules/payments/public/points.js");
const { assertDecoratorCallsInner } = await import("../../src/services/decoration/contract.js");
const { decorated } = await import("../../src/services/decoration/registry.js");
const { ordersTakeUnrecordedGatewayEvents } =
  await import("../../src/services/checkout/stripe-webhook.service.js");
const { depositsTakeGatewayRefunds } =
  await import("../../src/services/payments/wallet-deposit-refund.decorator.js");
const { handleStripeEvent } = await import("../../src/services/payments/stripe-webhook.service.js");
const { createOrder } = await import("../../src/repositories/order/order.repository.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
type Handle = import("../../src/modules/payments/public/points.js").HandleUnrecordedGatewayEvent;

/**
 * `payments.gateway.unrecorded` (M81 T81.8): what is done with a gateway's
 * event that names no attempt in the payment ledger. The payments module
 * answers that nobody takes it; commerce takes what is about one of its
 * orders, which it finds by the gateway's reference the order keeps.
 *
 * It is what is left of `payments.settle.order` (T81.7), which a registry of
 * payable kinds replaced before 2.0.0 shipped: an attempt the ledger DID
 * record is settled against its kind, and that is held in
 * `test/contract/payable-kinds.test.ts`. Held here through the Stripe webhook's
 * own handler, with commerce composed and without it.
 */

const compose = (...modules: [string, ...string[]]) =>
  composeSelection(selectModules(modules), undefined);

/** Who wraps the point in a composition, as `owner:key`. */
const wrappers = (composition: ReturnType<typeof compose>) =>
  composition
    .slot<{ key: string; target: string }>("decorators")
    .owned.filter(({ entry }) => entry.target === PAYMENTS_UNRECORDED_GATEWAY_EVENT.id)
    .map(({ owner, entry }) => `${owner}:${entry.key}`);

const WITHOUT_A_SHOP = compose("wallet", "payments");
const WITH_A_SHOP = compose("content", "commerce");

const nobody: Handle = () => Promise.resolve(false);

/**
 * An unpaid order that carries a gateway's reference and has NO attempt in the
 * ledger: what an order paid for before the ledger existed looks like. Written
 * where commerce is composed, as a shop writes one.
 */
async function orderWithOnlyAReference(number: string, intentId: string) {
  const order = await runInComposition(WITH_A_SHOP, () =>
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
      lines: [{ productEntryId: null, title: "Bag", reference: number, unitPriceCents: 10000 }],
    }),
  );
  await prisma.order.update({ where: { id: order.id }, data: { paymentIntentId: intentId } });
  return order;
}

/** Stripe's confirmation of an intent: what it received, 100.00 EUR unless said otherwise. */
const succeeded = (
  id: string,
  intentId: string,
  received: { amount_received?: number; currency?: string } = {
    amount_received: 10000,
    currency: "eur",
  },
) => ({
  id,
  type: "payment_intent.succeeded",
  data: { object: { id: intentId, metadata: {}, ...received } },
});
const mismatchAlerts = () =>
  notifyMock.notify.mock.calls.filter(([event]) => event === "payments.amount_mismatch");
const orderOf = (orderId: string) => prisma.order.findUniqueOrThrow({ where: { id: orderId } });

describe("payments.gateway.unrecorded (T81.8)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    vi.clearAllMocks();
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
  });

  it("is declared by payments, experimental, since 2.0.0", () => {
    expect(
      extensionPointCatalogue(WITHOUT_A_SHOP).find(
        (row) => row.id === PAYMENTS_UNRECORDED_GATEWAY_EVENT.id,
      ),
    ).toMatchObject({
      kind: "decoratable",
      owner: "payments",
      stability: "experimental",
      since: "2.0.0",
      contractTest: "test/contract/payments-points.test.ts",
    });
  });

  it("is answered by payments for a wallet top-up's refund, and by commerce for an order", () => {
    const deposits = "payments:payments.deposit-takes-gateway-refund";
    expect(wrappers(WITHOUT_A_SHOP)).toEqual([deposits]);
    expect(wrappers(compose("content", "wallet", "payments"))).toEqual([deposits]);
    expect(wrappers(WITH_A_SHOP)).toEqual([
      deposits,
      "commerce:commerce.order-takes-unrecorded-gateway-event",
    ]);
  });

  it("the deposit's decorator leaves an event about no deposit to whoever was asked before (F-163)", async () => {
    await assertDecoratorCallsInner(depositsTakeGatewayRefunds, {
      args: [
        {
          providerKey: "stripe",
          kind: "refunded",
          providerRef: "pi_nobodys",
          metadata: {},
          amountMinor: 10000,
          currencyCode: "eur",
        },
      ],
      returns: false,
    });
  });

  it("commerce's decorator leaves an event about no order to whoever was asked before", async () => {
    await assertDecoratorCallsInner(ordersTakeUnrecordedGatewayEvents, {
      args: [
        {
          providerKey: "stripe",
          kind: "paid",
          providerRef: "pi_nobodys",
          metadata: {},
          amountMinor: 10000,
          currencyCode: "eur",
        },
      ],
      returns: false,
    });
  });

  it("commerce's decorator takes an event about an order, and asks nobody else", async () => {
    const order = await orderWithOnlyAReference("U-1", "pi_u1");
    let asked = 0;
    const inner: Handle = () => {
      asked += 1;
      return Promise.resolve(false);
    };
    const taken = await runInComposition(WITH_A_SHOP, () =>
      ordersTakeUnrecordedGatewayEvents.decorate(inner)({
        providerKey: "stripe",
        kind: "paid",
        providerRef: "pi_u1",
        metadata: {},
        amountMinor: 10000,
        currencyCode: "eur",
      }),
    );
    expect(taken).toBe(true);
    expect(asked).toBe(0);
    expect((await orderOf(order.id)).paymentStatus).toBe("PAID");
  });

  it("without a shop, a Stripe event that names no attempt moves no order", async () => {
    const order = await orderWithOnlyAReference("U-2", "pi_u2");
    const before = await orderOf(order.id);
    await runInComposition(WITHOUT_A_SHOP, () => handleStripeEvent(succeeded("evt_u2", "pi_u2")));
    const after = await orderOf(order.id);
    expect(after.paymentStatus).toBe("PENDING");
    expect(after.stateKey).toBe(before.stateKey);
    expect(await prisma.paymentTransaction.count()).toBe(0);
  });

  it("with a shop, the same event drives the order to paid, and a refund made at the gateway is recorded", async () => {
    const order = await orderWithOnlyAReference("U-3", "pi_u3");
    await runInComposition(WITH_A_SHOP, () => handleStripeEvent(succeeded("evt_u3", "pi_u3")));
    expect((await orderOf(order.id)).paymentStatus).toBe("PAID");

    await runInComposition(WITH_A_SHOP, () =>
      handleStripeEvent({
        id: "evt_u3_refund",
        type: "charge.refunded",
        data: { object: { id: "ch_u3", payment_intent: "pi_u3" } },
      }),
    );
    expect((await orderOf(order.id)).paymentStatus).toBe("REFUNDED");
    // Neither went through the ledger: there was no attempt to settle.
    expect(await prisma.paymentTransaction.count()).toBe(0);
    expect(mismatchAlerts()).toHaveLength(0);
  });

  it.each([
    ["another amount", { amount_received: 9999, currency: "eur" }],
    ["another currency", { amount_received: 10000, currency: "usd" }],
    ["no amount at all", {}],
  ])(
    "🔒 with a shop, a confirmation of %s than the order owes moves no order, and is kept for an operator",
    async (_what, received) => {
      const order = await orderWithOnlyAReference("U-4", "pi_u4");
      const before = await orderOf(order.id);

      await runInComposition(WITH_A_SHOP, () =>
        handleStripeEvent(succeeded("evt_u4", "pi_u4", received)),
      );
      // The gateway repeats itself: nothing more happens, and nobody is told twice.
      await runInComposition(WITH_A_SHOP, () =>
        handleStripeEvent(succeeded("evt_u4_again", "pi_u4", received)),
      );

      const after = await orderOf(order.id);
      expect(after.paymentStatus).toBe("PENDING");
      expect(after.stateKey).toBe(before.stateKey);
      expect(after.paidCents).toBe(0);
      // Kept like any other mismatch: one open attempt for what the ORDER
      // owes, marked, and ops told once.
      expect(
        await prisma.paymentTransaction.findMany({
          select: {
            status: true,
            amountMinor: true,
            currencyCode: true,
            relatedType: true,
            relatedId: true,
            providerRef: true,
            opsFlag: true,
          },
        }),
      ).toEqual([
        {
          status: "PENDING",
          amountMinor: 10000,
          currencyCode: "EUR",
          relatedType: "order",
          relatedId: order.id,
          providerRef: "pi_u4",
          opsFlag: "payments.amount_mismatch",
        },
      ]);
      expect(mismatchAlerts()).toHaveLength(1);
    },
  );

  it("🔒 and the other direction: after a refused confirmation, one for what the order owes settles it", async () => {
    const order = await orderWithOnlyAReference("U-5", "pi_u5");
    await runInComposition(WITH_A_SHOP, () =>
      handleStripeEvent(succeeded("evt_u5", "pi_u5", { amount_received: 1, currency: "eur" })),
    );
    expect((await orderOf(order.id)).paymentStatus).toBe("PENDING");

    await runInComposition(WITH_A_SHOP, () =>
      handleStripeEvent(succeeded("evt_u5_right", "pi_u5")),
    );

    expect((await orderOf(order.id)).paymentStatus).toBe("PAID");
    expect(
      await prisma.paymentTransaction.findMany({ select: { status: true, providerRef: true } }),
    ).toEqual([{ status: "CONFIRMED", providerRef: "pi_u5" }]);
    expect(mismatchAlerts()).toHaveLength(1);
  });
});
