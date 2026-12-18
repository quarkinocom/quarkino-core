import { composeFirstParty } from "../helpers/composition.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  PaymentProvider,
  PaymentRefundInput,
} from "../../src/services/payments/providers/types.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";

/**
 * Refunding through a second gateway (M62b T62.4, #2 — AC 4, AC 5, AC 7).
 *
 * ## The milestone's actual finding lives in the first describe
 *
 * `refund` is not optional on the port, and neither is its return: a
 * reconciliation joins on the gateway's own id (#677). **ZarinPal documents no
 * refund.** It has a thirty-minute *reverse* (`-63`) and nothing else, so a
 * customer returning a product a week later cannot be paid back through this
 * provider at all.
 *
 * That is a fact about the gateway, not a gap in the adapter, and the only
 * question is how it is expressed. `{ kind: "none" }` — the branch the offline
 * provider returns — would compile and would be a lie: it means *the refund
 * happened and the gateway names no reference*, and `refund-claim.ts` records
 * it as `SUCCEEDED`. A row saying a customer had been paid back when nothing
 * was sent is worse than any error.
 *
 * So it throws, and this file asserts what the claim machinery then does with
 * it: a `FAILED` attempt carrying the reason, and the claim GIVEN BACK, so the
 * money stays refundable by whatever channel the shop actually uses.
 *
 * ## And AC 5 is exercised against a provider that is not Stripe
 *
 * `refund-claim.ts` has only ever been raced against Stripe. The second
 * describe puts a redirect-shaped fake behind it and asserts the property the
 * mechanism exists for: a claim whose gateway call never answered is NOT given
 * back, so a retry allocates nothing and cannot pay the same money twice.
 */
const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { addTestPaymentProvider, removeTestPaymentProvider } =
  await import("../../src/services/payments/providers/registry.js");
const { createOrder } = await import("../../src/repositories/order/order.repository.js");
const { refundOrderPayment, refundIdempotencyKey } =
  await import("../../src/services/order/refund-claim.js");
const { getOrderForAdmin } = await import("../../src/services/order/order-admin.service.js");

/** The desk's own reach — this shop, its own orders. */
const REACH = { organizationId: ROOT_ORGANIZATION_ID, orgScope: "own_org" as const };

/** A €100 card order, settled, behind whichever gateway the test names. */
async function paidOrder(providerKey: string) {
  const order = await createOrder({
    organizationId: ROOT_ORGANIZATION_ID,
    userId: null,
    email: "buyer@example.com",
    subtotalCents: 10000,
    discountCents: 0,
    shippingCents: 0,
    totalCents: 10000,
    netCents: 8197,
    vatCents: 1803,
    shippingVatInclusive: true,
    giftPackaging: false,
    deliveryType: "HOME_DELIVERY",
    lines: [{ productEntryId: null, title: "Bag", reference: "REF-1", unitPriceCents: 10000 }],
  });
  return prisma.order.update({
    where: { id: order.id },
    data: {
      paymentStatus: "PAID",
      paymentProviderKey: providerKey,
      paymentIntentId: `ref_${order.id}`,
      paidAt: new Date(),
    },
  });
}

/** This order's attempts, oldest first — never a global count. */
function attemptsFor(orderId: string) {
  return prisma.orderRefundAttempt.findMany({
    where: { orderId },
    orderBy: { refundedBeforeMinor: "asc" },
  });
}

beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

// An order's creation states a domain event, which is read from the composed units (M76 T76.3): this
// file builds no app.
await composeFirstParty();

describe("🔴 a gateway that cannot refund says so, and is not recorded as having refunded", () => {
  it("records a FAILED attempt with the reason and gives the claim back (AC 4, AC 7)", async () => {
    const order = await paidOrder("zarinpal");

    await expect(refundOrderPayment(order.id)).rejects.toThrow();

    const attempts = await attemptsFor(order.id);
    expect(attempts).toHaveLength(1);
    // FAILED, not SUCCEEDED-with-no-reference. The difference is whether the
    // books believe a customer has their money.
    expect(attempts[0]!.outcome).toBe("FAILED");
    expect(attempts[0]!.failureReason ?? "").not.toBe("");
    // No gateway reference, and the column that says WHERE a reference would
    // have come from is not claiming one either.
    expect(attempts[0]!.refundRef).toBeNull();

    // The claim was released: the money is still refundable, by hand, through
    // whatever channel the shop actually uses.
    const after = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(after.refundedCents, "a refund that never happened must not be in the total").toBe(0);
  });

  it("is a FAILED classification, not an ERROR one — the money certainly did not move", async () => {
    const order = await paidOrder("zarinpal");
    await expect(refundOrderPayment(order.id)).rejects.toThrow();
    // ERROR means "we never heard", and holds the claim because the money may
    // be in flight. Here nothing was ever sent, so holding it would strand a
    // refundable balance for a reason that does not exist.
    const [attempt] = await attemptsFor(order.id);
    expect(attempt!.outcome).not.toBe("ERROR");
  });

  it("🔴 #736 AC2/AC4 — the ORDER DESK is told before the action is offered", async () => {
    // The flag is proved by its caller, not by its own declaration. This builds
    // the read an operator's screen makes — `getOrderForAdmin`, the one read —
    // and asserts the ANSWER, which is what AC 4 asks for: `expect(provider
    // .supportsRefund).toBe(false)` would pass against a flag nothing consults,
    // which is the exact defect T62.4 found in `supportsCurrency` and the whole
    // reason this issue exists rather than a one-line commit.
    const zarinpal = await paidOrder("zarinpal");
    const stripe = await paidOrder("stripe");

    expect(
      (await getOrderForAdmin(zarinpal.id, REACH)).refundSupported,
      "the desk would offer a refund the shop's gateway has never been able to perform",
    ).toBe(false);
    // The control. Without it "false" is consistent with a field that is always
    // false, which would take the refund action away from every shop.
    expect((await getOrderForAdmin(stripe.id, REACH)).refundSupported).toBe(true);
  });

  it("🔒 #736 AC3 — the flag is a courtesy to the caller, never the enforcement", async () => {
    // A refund attempted ANYWAY — past the desk, from a script, from a retry —
    // is still refused and still recorded. A flag that quietly became the guard
    // would be a guard one `if` away from being removed by somebody tidying a
    // UI concern out of a service.
    const order = await paidOrder("zarinpal");
    expect((await getOrderForAdmin(order.id, REACH)).refundSupported).toBe(false);

    await expect(refundOrderPayment(order.id)).rejects.toThrow();
    const attempts = await attemptsFor(order.id);
    expect(attempts, "the refusal was not recorded").toHaveLength(1);
    expect(attempts[0]!.outcome).toBe("FAILED");
  });

  it("🔴 an order with no gateway behind it is not offered a gateway refund either", async () => {
    // Store credit covered it, or it is unpaid: `paymentProviderKey` is null.
    // There is no gateway to reverse, and the desk must not offer one — the
    // helper collapses all three "no" answers deliberately, and the attempt's
    // own refusal is where the distinction between them lives.
    const order = await paidOrder("stripe");
    await prisma.order.update({
      where: { id: order.id },
      data: { paymentProviderKey: null },
    });
    expect((await getOrderForAdmin(order.id, REACH)).refundSupported).toBe(false);
  });

  it("🔴 a provider the shop has since unregistered answers false, not true", async () => {
    // The order was settled through a gateway that is no longer registered.
    // `providerSupportsRefund` reads `supportsRefund !== false`, and an absent
    // PROVIDER must not take the same branch as an absent FLAG: "we could not
    // find the gateway" is not "the gateway can do it".
    const order = await paidOrder("a-gateway-nobody-registered");
    expect((await getOrderForAdmin(order.id, REACH)).refundSupported).toBe(false);
  });
});

describe("the claim mechanism, against a provider that is not Stripe (AC 5)", () => {
  let seen: PaymentRefundInput[] = [];
  let nextError: Error | null = null;

  /** A redirect-shaped gateway that records what it was asked to refund. */
  const redirectGateway: PaymentProvider = {
    key: "fakeredirect",
    label: "Fake redirect gateway",
    supportsReturn: true,
    completeReturn: () =>
      Promise.resolve({ kind: "unattributable" as const, reason: "not under test here" }),
    startPayment: () =>
      Promise.resolve({ kind: "redirect" as const, providerRef: "a", status: "pending" }),
    refund: (input) => {
      seen.push(input);
      if (nextError) return Promise.reject(nextError);
      return Promise.resolve({ kind: "gateway" as const, ref: `rf_${seen.length}` });
    },
  };

  beforeEach(() => {
    seen = [];
    nextError = null;
    addTestPaymentProvider(redirectGateway);
  });
  afterEach(() => {
    removeTestPaymentProvider("fakeredirect");
  });

  it("passes the key derived from the CLAIM, not one minted per attempt", async () => {
    const order = await paidOrder("fakeredirect");
    await refundOrderPayment(order.id, 4000);

    expect(seen).toHaveLength(1);
    // Derived from the order, the balance before the claim and the amount —
    // so the same claim retried is the same key, and a per-attempt key (which
    // would dedupe nothing) is visibly not what was sent.
    expect(seen[0]!.idempotencyKey).toBe(refundIdempotencyKey(order.id, 0, 4000));
    expect((await attemptsFor(order.id))[0]!.refundRef).toBe("rf_1");
  });

  it("🔒 a call that never answered does not let a retry pay the same money twice", async () => {
    const order = await paidOrder("fakeredirect");
    // A crash-shaped failure: a transport error, which `classifyRefundFailure`
    // reads as ERROR — we do not know whether the money left.
    nextError = new TypeError("fetch failed");
    await expect(refundOrderPayment(order.id)).rejects.toThrow();

    const [first] = await attemptsFor(order.id);
    expect(first!.outcome).toBe("ERROR");
    // The claim was NOT released, so the balance is already spoken for.
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).refundedCents).toBe(
      10000,
    );

    // The retry therefore allocates nothing and never reaches the gateway —
    // which is the property, not the error message. Since #9 (F-099) it says
    // so: a silent "nothing to refund" let the move it ran in mark the order
    // refunded on nobody's knowledge that the money had left.
    nextError = null;
    await expect(refundOrderPayment(order.id)).rejects.toMatchObject({
      messageKey: "refund_resolution.attempt_unanswered",
    });
    expect(seen, "the gateway was asked once, for money that may already have left").toHaveLength(
      1,
    );
  });

  it("a refused refund IS released, so it can be retried once the reason is fixed", async () => {
    const order = await paidOrder("fakeredirect");
    const { BadRequestError } = await import("../../src/utils/app-error.js");
    // An `AppError` is what `classifyRefundFailure` reads as "the gateway
    // answered no" — the branch that releases the claim.
    nextError = new BadRequestError("the gateway declined this refund");
    await expect(refundOrderPayment(order.id)).rejects.toThrow();
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).refundedCents).toBe(
      0,
    );

    nextError = null;
    const claim = await refundOrderPayment(order.id);
    expect(claim).not.toBeNull();
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).refundedCents).toBe(
      10000,
    );
  });
});
