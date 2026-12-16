import { afterEach, beforeEach, describe, expect, it } from "vitest";

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { addTestPaymentProvider, removeTestPaymentProvider } =
  await import("../../src/services/payments/providers/registry.js");
const {
  authoriseMandate,
  chargeMandate,
  listOwnMandates,
  providerSupportsMandates,
  readOwnMandate,
  revokeMandate,
  MandateUnsupportedError,
} = await import("../../src/services/membership/mandate.service.js");
type MandateUnsupported = InstanceType<typeof MandateUnsupportedError>;
const { createPlan, createPlanCategory } =
  await import("../../src/services/membership/plan.service.js");
const { activate } = await import("../../src/services/membership/subscription.service.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

import type {
  MandateChargeOutcome,
  PaymentProvider,
} from "../../src/services/payments/providers/types.js";
import { composeFirstParty } from "../helpers/composition.js";

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * The stored mandate (M48 T48.4a).
 *
 * ## No real gateway is called, ever
 *
 * Every test here drives a FAKE provider registered into the same registry
 * Stripe uses. That is the DoD's requirement and it is also the only honest way
 * to assert the four outcome classes: a real gateway cannot be asked to produce
 * a hard decline on demand, so a suite that used one would test the happy path
 * and hope about the rest — and the rest is where a renewal system loses
 * customers.
 *
 * ## The column test is the one to keep
 *
 * AC2 is asserted over `information_schema`, not by reading the file. The
 * failure mode it guards is not this code; it is the field somebody adds in a
 * year "just for the receipt", which is how a display hint becomes a card
 * record one column at a time.
 */
describe("payment mandates (M48 T48.4a)", () => {
  const actor = {
    id: "admin_1",
    organizationId: ROOT_ORGANIZATION_ID,
    orgScope: "own_org" as const,
  };

  let userId: string;
  let otherUserId: string;
  let outcome: MandateChargeOutcome;
  let charged: { idempotencyKey: string; amountMinor: number }[] = [];
  let revoked: string[] = [];

  /** A gateway that can hold a mandate, and does exactly what the test says. */
  const fake: PaymentProvider = {
    key: "fake",
    label: "Fake gateway",
    startPayment: () =>
      Promise.resolve({ kind: "none" as const, providerRef: "pi_fake", status: "succeeded" }),
    refund: () => Promise.resolve({ kind: "gateway" as const, ref: "re_fake" }),
    supportsMandates: true,
    // A token per REFERENCE, as a real gateway gives: a payment method belongs
    // to one customer, and two accounts never share one.
    authoriseMandate: (input) =>
      Promise.resolve({
        providerToken: `pm_${input.reference}`,
        displayBrand: "visa",
        displayLast4: "4242",
        status: "succeeded",
      }),
    chargeMandate: (input) => {
      charged.push({ idempotencyKey: input.idempotencyKey, amountMinor: input.amountMinor });
      return Promise.resolve(outcome);
    },
    revokeMandate: (token) => {
      revoked.push(token);
      return Promise.resolve();
    },
  };

  /** A gateway that cannot, and says so — the offline provider's shape. */
  const cannot: PaymentProvider = {
    key: "cannot",
    label: "No mandates here",
    startPayment: () =>
      Promise.resolve({ kind: "none" as const, providerRef: "x", status: "awaiting_receipt" }),
    refund: () => Promise.resolve({ kind: "gateway" as const, ref: "re_fake" }),
    supportsMandates: false,
  };

  beforeEach(async () => {
    await resetDatabase();
    charged = [];
    revoked = [];
    outcome = { kind: "succeeded", providerRef: "pi_ok", status: "succeeded" };
    addTestPaymentProvider(fake);
    addTestPaymentProvider(cannot);
    userId = (await prisma.user.create({ data: { email: "a@example.com" } })).id;
    otherUserId = (await prisma.user.create({ data: { email: "b@example.com" } })).id;
  });

  afterEach(() => {
    removeTestPaymentProvider("fake");
    removeTestPaymentProvider("cannot");
  });

  /**
   * Authorise, and assert a mandate actually came back.
   *
   * `authoriseMandate` answers `null` when the flow offered no mandate to take
   * (#891) — a payment the customer did not agree to have stored. Every case in
   * this file drives a fake that offers one, so a null here is the fake having
   * stopped doing that, and unwrapping it with `!` would turn that into a
   * confusing failure three lines later instead of a named one here.
   */
  const authorise = async (over: Record<string, unknown> = {}) => {
    const result = await authoriseMandate({
      userId,
      providerKey: "fake",
      providerRef: "pi_customer_present",
      reference: "ref-1",
      currencyCode: "EUR",
      ...over,
    });
    expect(result, "the provider offered no mandate to store").not.toBeNull();
    return result!;
  };

  // --- AC2: no card data, asserted over the columns -------------------------

  it("persists no card number, expiry or security code — asserted over the table", async () => {
    const columns = await prisma.$queryRaw<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns
       WHERE table_name = 'payment_mandates'
    `;
    const names = columns.map((c) => c.column_name);

    // Anything that could BE a card, or grow into one.
    for (const forbidden of [
      "pan",
      "card_number",
      "number",
      "expiry",
      "exp_month",
      "exp_year",
      "expiry_month",
      "expiry_year",
      "cvc",
      "cvv",
      "security_code",
      "cardholder_name",
    ]) {
      expect(names, `payment_mandates must never hold \`${forbidden}\``).not.toContain(forbidden);
    }
    // What it holds instead: the gateway's token and the gateway's own hint.
    expect(names).toContain("provider_token");
    expect(names).toContain("display_brand");
    expect(names).toContain("display_last4");
  });

  it("stores only what the provider reported, and never exposes the token", async () => {
    const { mandate } = await authorise();
    expect(mandate.displayBrand).toBe("visa");
    expect(mandate.displayLast4).toBe("4242");
    // The token is the whole authorisation to charge somebody. It is in the
    // row and never in a response.
    expect(Object.keys(mandate)).not.toContain("providerToken");

    const row = await prisma.paymentMandate.findFirstOrThrow({ where: { userId } });
    expect(row.providerToken).toBe("pm_ref-1");
  });

  // --- AC1: taken during a customer-present payment -------------------------

  it("attaches the mandate to the customer with no second checkout", async () => {
    const { mandate } = await authorise();
    const rows = await prisma.paymentMandate.findMany({ where: { userId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe(mandate.id);
    expect(rows[0]!.status).toBe("ACTIVE");
  });

  it("re-authorising the same card updates the one row rather than adding a second", async () => {
    const first = await authorise();
    const again = await authorise();
    expect(again.mandate.id).toBe(first.mandate.id);
    expect(await prisma.paymentMandate.count({ where: { userId } })).toBe(1);
  });

  /**
   * A gateway should never return one customer's token for another's card, and
   * that is precisely why this is refused rather than handled.
   *
   * The uniqueness key is (provider, token), so an upsert would have moved
   * somebody else's stored card onto this account and the next renewal would
   * have charged the wrong human being. Found by a test whose fake provider
   * returned a constant token — an unrealistic fake that exposed a real gap.
   */
  it("refuses a token that already belongs to another account", async () => {
    await authorise();
    await expect(authorise({ userId: otherUserId })).rejects.toMatchObject({ statusCode: 400 });

    // The first customer's row is untouched — not reassigned, not duplicated.
    const rows = await prisma.paymentMandate.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.userId).toBe(userId);
  });

  // --- AC3: a provider that cannot, refuses and names itself -----------------

  it("refuses a mandate on a provider that cannot hold one, naming the provider", async () => {
    const error = await authorise({ providerKey: "cannot" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MandateUnsupportedError);
    expect((error as MandateUnsupported).providerKey).toBe("cannot");
    expect((error as { messageKey?: string }).messageKey).toBe("membership.mandate_unsupported");
    // Nothing was written: it never returns a mandate that cannot be charged.
    expect(await prisma.paymentMandate.count()).toBe(0);
  });

  it("says the OFFLINE provider cannot hold a mandate — the shipped instance's case", async () => {
    // Not a fake: the real registered offline provider, which is what an
    // instance settling by bank transfer actually uses.
    await import("../../src/services/payments/providers/offline.provider.js");
    expect(providerSupportsMandates("offline")).toBe(false);
    expect(providerSupportsMandates("fake")).toBe(true);
  });

  // --- AC4: four classified outcomes, not a boolean --------------------------

  it("returns a classified outcome for each of the four cases", async () => {
    const { mandate } = await authorise();
    const charge = {
      amountMinor: 1200,
      currencyCode: "EUR",
      reference: "r",
      idempotencyKey: "k1",
    };

    for (const expected of [
      { kind: "succeeded", providerRef: "pi_ok", status: "succeeded" },
      { kind: "soft_decline", reason: "insufficient_funds" },
      { kind: "authentication_required", providerRef: "pi_3ds" },
    ] as MandateChargeOutcome[]) {
      outcome = expected;
      const result = await chargeMandate(mandate.id, charge);
      expect(result.kind).toBe(expected.kind);
    }
  });

  it("marks a HARD decline unusable and stops it being retried", async () => {
    const { mandate } = await authorise();
    outcome = { kind: "hard_decline", reason: "stolen_card" };

    const result = await chargeMandate(mandate.id, {
      amountMinor: 1200,
      currencyCode: "EUR",
      reference: "r",
      idempotencyKey: "k",
    });
    expect(result.kind).toBe("hard_decline");

    const row = await prisma.paymentMandate.findUniqueOrThrow({ where: { id: mandate.id } });
    expect(row.status).toBe("UNUSABLE");
    expect(row.unusableReason).toBe("stolen_card");

    // And it cannot be charged again — refused BEFORE the gateway is touched,
    // because charging a dead authorisation is what becomes a chargeback.
    const attemptsBefore = charged.length;
    await expect(
      chargeMandate(mandate.id, {
        amountMinor: 1200,
        currencyCode: "EUR",
        reference: "r",
        idempotencyKey: "k2",
      }),
    ).rejects.toMatchObject({ messageKey: "membership.mandate_not_chargeable" });
    expect(charged.length, "the gateway must not be called for a dead mandate").toBe(
      attemptsBefore,
    );
  });

  it("does NOT mark a soft decline or an SCA challenge unusable", async () => {
    for (const soft of [
      { kind: "soft_decline", reason: "insufficient_funds" },
      { kind: "authentication_required", providerRef: "pi_3ds" },
    ] as MandateChargeOutcome[]) {
      const { mandate } = await authorise();
      outcome = soft;
      await chargeMandate(mandate.id, {
        amountMinor: 1200,
        currencyCode: "EUR",
        reference: "r",
        idempotencyKey: `k-${soft.kind}`,
      });
      const row = await prisma.paymentMandate.findUniqueOrThrow({ where: { id: mandate.id } });
      // An SCA challenge is emphatically not a failure to back off from, and a
      // temporary decline is not a closed account.
      expect(row.status, `${soft.kind} must not kill the mandate`).toBe("ACTIVE");
      await prisma.paymentMandate.deleteMany({ where: { id: mandate.id } });
    }
  });

  it("stops the subscriptions a hard-declined mandate was renewing", async () => {
    const { mandate } = await authorise();
    const categoryId = (await createPlanCategory(actor, { key: "tier", name: "Tier" })).category.id;
    const planId = (
      await createPlan(actor, {
        key: "gold",
        name: "Gold",
        categoryId,
        volumeType: "TIME",
        termUnit: "MONTH",
        termCount: 1,
      })
    ).plan.id;
    const { subscription } = await activate({ userId, planId, source: "PURCHASED" });
    await prisma.subscription.update({
      where: { id: subscription.id },
      data: { autoRenew: true, mandateId: mandate.id },
    });

    outcome = { kind: "hard_decline", reason: "account_closed" };
    await chargeMandate(mandate.id, {
      amountMinor: 1200,
      currencyCode: "EUR",
      reference: "r",
      idempotencyKey: "k",
    });

    const after = await prisma.subscription.findUniqueOrThrow({ where: { id: subscription.id } });
    expect(after.autoRenew).toBe(false);
    // The MEMBERSHIP survives: the customer paid for the period they are in,
    // and losing a card is not a cancellation.
    expect(after.status).toBe("ACTIVE");
  });

  // --- AC7: revoked at the gateway, not merely forgotten --------------------

  it("revokes the provider-side token, not only the local row", async () => {
    const { mandate } = await authorise();
    await revokeMandate(mandate.id);

    expect(revoked, "the gateway must be told, or the authorisation is still live").toEqual([
      "pm_ref-1",
    ]);
    const row = await prisma.paymentMandate.findUniqueOrThrow({ where: { id: mandate.id } });
    expect(row.status).toBe("REVOKED");
    expect(row.revokedAt).not.toBeNull();
  });

  // --- ownership ------------------------------------------------------------

  it("shows a customer their own mandates and 404s on another's", async () => {
    const { mandate } = await authorise();
    await authorise({ userId: otherUserId, reference: "ref-2" });

    const mine = await listOwnMandates(userId);
    expect(mine.mandates.map((m) => m.id)).toEqual([mandate.id]);

    const theirs = await prisma.paymentMandate.findFirstOrThrow({
      where: { userId: otherUserId },
    });
    await expect(readOwnMandate(userId, theirs.id)).rejects.toMatchObject({ statusCode: 404 });
    // Identical to an id that does not exist, or the endpoint is an oracle.
    await expect(readOwnMandate(userId, "nope")).rejects.toMatchObject({ statusCode: 404 });
  });

  // --- the database refuses an incoherent row -------------------------------

  it("refuses auto-renewal with no mandate behind it, at the database", async () => {
    const categoryId = (await createPlanCategory(actor, { key: "tier-two", name: "Tier two" }))
      .category.id;
    const planId = (
      await createPlan(actor, {
        key: "silver",
        name: "Silver",
        categoryId,
        volumeType: "TIME",
        termUnit: "MONTH",
        termCount: 1,
      })
    ).plan.id;
    const { subscription } = await activate({ userId, planId, source: "PURCHASED" });

    // A subscription that claims to renew itself with nothing to charge is one
    // the sweep would pick up every run and fail on every time.
    await expect(
      prisma.subscription.update({
        where: { id: subscription.id },
        data: { autoRenew: true },
      }),
    ).rejects.toThrow();
  });
});
