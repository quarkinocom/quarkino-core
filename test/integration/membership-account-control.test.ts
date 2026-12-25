import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { addTestPaymentProvider, removeTestPaymentProvider } =
  await import("../../src/services/payments/providers/registry.js");
const { authoriseMandate, chargeMandate, listOwnMandates, readOwnMandate, revokeMandate } =
  await import("../../src/services/membership/mandate.service.js");
const { createPlan, createPlanCategory } =
  await import("../../src/services/membership/plan.service.js");
const { activate, setAutoRenew } =
  await import("../../src/services/membership/subscription.service.js");
const { nextCharge } = await import("../../src/services/membership/next-charge.js");
const { attemptRenewal } = await import("../../src/services/membership/renewal.service.js");
const notifyModule = await import("../../src/services/notifications/notify.js");
const { bustEntitlements } = await import("../../src/lib/cache/entitlement-cache.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

import type { PaymentProvider } from "../../src/services/payments/providers/types.js";
import { composeFirstParty } from "../helpers/composition.js";

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * The customer's control of their own mandate (M48 T48.4c).
 *
 * Automatic billing a customer cannot see or stop is the thing that generates
 * chargebacks and complaints to a regulator, so this surface is what makes the
 * recurring charge legitimate rather than merely functional.
 *
 * AC5 is enumerated PER ENDPOINT rather than proved once, because ownership on
 * a money surface is not a thing to assume from one example — and every
 * endpoint here is addressed by an id somebody else's id would also fit.
 */
describe("the customer's own membership controls (M48 T48.4c)", () => {
  const actor = {
    id: "admin_1",
    organizationId: ROOT_ORGANIZATION_ID,
    orgScope: "own_org" as const,
  };

  let planId: string;
  let mine: string;
  let mySubscription: string;
  let theirSubscription: string;
  let myMandate: string;
  let theirMandate: string;
  let revoked: string[] = [];

  const fake: PaymentProvider = {
    key: "fake",
    label: "Fake gateway",
    startPayment: () =>
      Promise.resolve({ kind: "none" as const, providerRef: "pi", status: "succeeded" }),
    refund: () => Promise.resolve({ kind: "gateway" as const, ref: "re_fake" }),
    supportsMandates: true,
    authoriseMandate: (input) =>
      Promise.resolve({
        providerToken: `pm_${input.reference}`,
        displayBrand: "visa",
        displayLast4: "4242",
        status: "succeeded",
      }),
    chargeMandate: () =>
      Promise.resolve({ kind: "succeeded" as const, providerRef: "pi_ok", status: "succeeded" }),
    revokeMandate: (token) => {
      revoked.push(token);
      return Promise.resolve();
    },
  };

  beforeEach(async () => {
    await resetDatabase();
    // A renewal is priced as an order is (F-158): the instance needs a currency
    // and the order workflow a first state.
    await seedOrderWorkflowForTest();
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", isDefault: true },
    });
    await bustEntitlements();
    revoked = [];
    vi.restoreAllMocks();
    addTestPaymentProvider(fake);

    const type = await prisma.contentType.create({
      data: { key: "product", name: "Product", kind: "COLLECTION" },
    });
    const product = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Gold",
        slug: "gold-membership",
        status: "PUBLISHED",
        data: { price_cents: 12000, currency: "EUR", product_kind: "SERVICE" },
      },
    });
    const categoryId = (await createPlanCategory(actor, { key: "tier", name: "Tier" })).category.id;
    planId = (
      await createPlan(actor, {
        key: "gold",
        name: "Gold",
        categoryId,
        volumeType: "TIME",
        termUnit: "MONTH",
        termCount: 1,
        productEntryId: product.id,
      })
    ).plan.id;

    const make = async (email: string) => {
      const user = await prisma.user.create({ data: { email } });
      // `authoriseMandate` answers null when the flow offered no mandate to
      // store (#891). The fake always offers one, so a null here is the fixture
      // breaking and it is named rather than unwrapped with `!`.
      const authorised = await authoriseMandate({
        userId: user.id,
        providerKey: "fake",
        providerRef: "pi_present",
        reference: `ref-${email}`,
        currencyCode: "EUR",
      });
      expect(authorised, "the fake offered no mandate to store").not.toBeNull();
      const mandate = authorised!.mandate.id;
      const sub = (await activate({ userId: user.id, planId, source: "PURCHASED" })).subscription;
      await prisma.subscription.update({
        where: { id: sub.id },
        data: { autoRenew: true, mandateId: mandate },
      });
      return { userId: user.id, subscriptionId: sub.id, mandateId: mandate };
    };

    const a = await make("mine@example.com");
    const b = await make("theirs@example.com");
    mine = a.userId;
    mySubscription = a.subscriptionId;
    myMandate = a.mandateId;
    theirSubscription = b.subscriptionId;
    theirMandate = b.mandateId;
  });

  afterEach(() => {
    removeTestPaymentProvider("fake");
  });

  // --- AC1: what will be charged, when, and on which card ------------------

  it("states the next charge date, amount and card before it happens", async () => {
    const { nextCharge: view } = await nextCharge(mine, mySubscription);
    expect(view.chargeAt).not.toBeNull();
    expect(view.amountMinor).toBe(12000);
    expect(view.currencyCode).toBe("EUR");
    // As the PROVIDER describes it, never assembled here.
    expect(view.card).toEqual({ brand: "visa", last4: "4242" });
  });

  it("says nothing will be charged when renewal is off, rather than inventing a date", async () => {
    await setAutoRenew(mine, mySubscription, false);
    const { nextCharge: view } = await nextCharge(mine, mySubscription);
    expect(view).toEqual({ chargeAt: null, amountMinor: null, currencyCode: null, card: null });
  });

  it("never exposes the provider token", async () => {
    const { mandates } = await listOwnMandates(mine);
    expect(mandates).toHaveLength(1);
    // The token is the whole authorisation to take somebody's money.
    expect(JSON.stringify(mandates)).not.toContain("pm_");
    expect(Object.keys(mandates[0]!)).not.toContain("providerToken");
  });

  // --- AC2: OFF is not a cancellation --------------------------------------

  it("leaves the membership running to its paid end date when renewal is turned off", async () => {
    const before = await prisma.subscription.findUniqueOrThrow({ where: { id: mySubscription } });
    const { subscription } = await setAutoRenew(mine, mySubscription, false);

    expect(subscription.status).toBe("ACTIVE");
    expect(subscription.cancelledAt).toBeNull();
    // The end date is untouched — turning renewal off must not shorten what was
    // already bought, and it is easy to implement as a cancellation by accident.
    expect(subscription.endsAt?.toISOString()).toBe(before.endsAt?.toISOString());
    expect(
      (await prisma.subscription.findUniqueOrThrow({ where: { id: mySubscription } })).autoRenew,
    ).toBe(false);
  });

  it("keeps the card, so turning it back on needs no re-entry", async () => {
    await setAutoRenew(mine, mySubscription, false);
    const row = await prisma.subscription.findUniqueOrThrow({ where: { id: mySubscription } });
    // Detaching would make "off and on again" require a card, which is how it
    // becomes a lost period.
    expect(row.mandateId).toBe(myMandate);
  });

  it("tells the customer once when renewal goes off, and not when it is already off", async () => {
    const notify = vi
      .spyOn(notifyModule, "notify")
      .mockResolvedValue({ accepted: 1, duplicates: 0, skipped: [], notEnqueued: 0, failed: 0 });
    await setAutoRenew(mine, mySubscription, false);
    await setAutoRenew(mine, mySubscription, false);
    expect(notify.mock.calls.filter((c) => c[0] === "membership.auto_renew_off")).toHaveLength(1);
  });

  // --- AC6: off then on again loses nothing --------------------------------

  it("produces no duplicate charge and no lost period when turned off and on again", async () => {
    const before = await prisma.subscription.findUniqueOrThrow({ where: { id: mySubscription } });

    await setAutoRenew(mine, mySubscription, false);
    await setAutoRenew(mine, mySubscription, true);

    const after = await prisma.subscription.findUniqueOrThrow({ where: { id: mySubscription } });
    expect(after.autoRenew).toBe(true);
    expect(after.endsAt?.toISOString()).toBe(before.endsAt?.toISOString());
    // Nothing was charged in between — the period was never due.
    expect(await prisma.subscriptionChargeAttempt.count()).toBe(0);
  });

  it("refuses to turn renewal on with no card to charge", async () => {
    await prisma.subscription.update({
      where: { id: mySubscription },
      data: { autoRenew: false, mandateId: null },
    });
    await expect(setAutoRenew(mine, mySubscription, true)).rejects.toMatchObject({
      statusCode: 409,
      messageKey: "membership.auto_renew_needs_card",
    });
  });

  // --- AC3: revoking goes to the gateway, and stops the renewal ------------

  it("revokes the provider-side token and stops the membership renewing", async () => {
    await readOwnMandate(mine, myMandate);
    await revokeMandate(myMandate);

    expect(revoked, "the gateway must be told, or the authorisation is still live").toHaveLength(1);
    const row = await prisma.subscription.findUniqueOrThrow({ where: { id: mySubscription } });
    expect(row.autoRenew).toBe(false);
    expect(row.mandateId).toBeNull();
    // Revoking a card is not a cancellation: the paid period runs on.
    expect(row.status).toBe("ACTIVE");
  });

  it("does not charge a revoked mandate on the next sweep", async () => {
    await revokeMandate(myMandate);
    await prisma.subscription.update({
      where: { id: mySubscription },
      data: {
        // Both dates: the check constraint refuses a term that ends before it
        // begins, and the activation above started it today.
        startsAt: new Date(Date.now() - 40 * 86_400_000),
        endsAt: new Date(Date.now() - 86_400_000),
      },
    });
    const result = await attemptRenewal(mySubscription);
    expect(result.claimed).toBe(false);
    expect(await prisma.subscriptionChargeAttempt.count()).toBe(0);
  });

  // --- #890: a revoked card is forgotten EVERYWHERE, and cannot be re-armed -

  it("🔴 a hard decline detaches a membership whose renewal was already off (#890)", async () => {
    // `chargeMandate`'s hard-decline branch carried the identical
    // `autoRenew: true` filter and the identical consequence — the issue names
    // it and stops there, because the reproduction it measured goes through
    // revoke. Reached here directly: a closed account must not leave a
    // membership naming a card the gateway will never honour again.
    //
    // 🔴 Renewal is turned OFF first, which is the whole case. With it on, the
    // old filter matched and this scenario would have passed against the defect.
    await setAutoRenew(mine, mySubscription, false);
    expect(
      (await prisma.subscription.findUniqueOrThrow({ where: { id: mySubscription } })).mandateId,
      "the fixture must still hold the card — that is what `setAutoRenew` promises",
    ).toBe(myMandate);

    removeTestPaymentProvider("fake");
    addTestPaymentProvider({
      ...fake,
      chargeMandate: () =>
        Promise.resolve({ kind: "hard_decline" as const, reason: "card_closed" }),
    });

    const outcome = await chargeMandate(myMandate, {
      amountMinor: 12000,
      currencyCode: "EUR",
      reference: "renewal-1",
      idempotencyKey: "idem-hard-decline",
    });
    expect(outcome.kind, "the fixture did not reach the hard-decline branch").toBe("hard_decline");

    expect(
      (await prisma.paymentMandate.findUniqueOrThrow({ where: { id: myMandate } })).status,
    ).toBe("UNUSABLE");
    const row = await prisma.subscription.findUniqueOrThrow({ where: { id: mySubscription } });
    expect(row.mandateId, "a card the gateway closed is not a card to keep pointing at").toBeNull();
    // Still not a cancellation.
    expect(row.status).toBe("ACTIVE");
  });

  it("🔴 turning renewal on asks whether the card is CHARGEABLE, not whether it exists (#890)", async () => {
    // The second repair on its own, with the first one's effect deliberately
    // undone: the pointer is left in place and only the mandate's status is
    // moved. That is what separates "there is a card" from "there is a card
    // that can be charged" — the guard read `mandateId` non-null, which is the
    // rule the check constraint encodes and is not the rule that matters.
    await setAutoRenew(mine, mySubscription, false);
    await prisma.paymentMandate.update({
      where: { id: myMandate },
      data: { status: "UNUSABLE", revokedAt: new Date(), unusableReason: "card_closed" },
    });
    expect(
      (await prisma.subscription.findUniqueOrThrow({ where: { id: mySubscription } })).mandateId,
      "the stale pointer is the premise of this scenario",
    ).toBe(myMandate);

    await expect(setAutoRenew(mine, mySubscription, true)).rejects.toMatchObject({
      statusCode: 409,
      messageKey: "membership.auto_renew_needs_card",
    });
    expect(
      (await prisma.subscription.findUniqueOrThrow({ where: { id: mySubscription } })).autoRenew,
    ).toBe(false);
  });

  it("🔴 and an ACTIVE card still arms it — the guard separates (#890)", async () => {
    // Without this the refusal above is consistent with a guard that refuses
    // every attempt to turn renewal on, which would break the feature and pass
    // both scenarios. Same subscription, same call, one field different.
    await setAutoRenew(mine, mySubscription, false);
    expect(
      (await prisma.paymentMandate.findUniqueOrThrow({ where: { id: myMandate } })).status,
    ).toBe("ACTIVE");

    const { subscription } = await setAutoRenew(mine, mySubscription, true);
    expect(subscription.autoRenew).toBe(true);
    expect(
      (await prisma.subscription.findUniqueOrThrow({ where: { id: mySubscription } })).mandateId,
    ).toBe(myMandate);
  });

  // --- AC5: ownership, ENUMERATED per endpoint -----------------------------

  /**
   * Every endpoint on this surface, one at a time.
   *
   * Not proved once and generalised: each of these is addressed by an id that
   * somebody else's id would also fit, and ownership on a money surface is
   * exactly the thing that gets asserted for the first endpoint and assumed for
   * the rest.
   */
  it("refuses another customer's SUBSCRIPTION on every endpoint that takes one", async () => {
    await expect(nextCharge(mine, theirSubscription)).rejects.toMatchObject({ statusCode: 404 });
    await expect(setAutoRenew(mine, theirSubscription, false)).rejects.toMatchObject({
      statusCode: 404,
    });

    // …and their subscription is untouched by the attempt.
    expect(
      (await prisma.subscription.findUniqueOrThrow({ where: { id: theirSubscription } })).autoRenew,
    ).toBe(true);
  });

  it("refuses another customer's CARD, and does not revoke it", async () => {
    await expect(readOwnMandate(mine, theirMandate)).rejects.toMatchObject({ statusCode: 404 });
    // `revokeMandate` takes an id and would otherwise revoke anybody's card for
    // anybody who knew one — the ownership read is what stands in front of it.
    expect(revoked).toHaveLength(0);
    expect(
      (await prisma.paymentMandate.findUniqueOrThrow({ where: { id: theirMandate } })).status,
    ).toBe("ACTIVE");
  });

  it("makes another customer's id indistinguishable from one that does not exist", async () => {
    // Both 404, or the endpoint is an enumeration oracle.
    const a = await nextCharge(mine, theirSubscription).catch((e: unknown) => e);
    const b = await nextCharge(mine, "does-not-exist").catch((e: unknown) => e);
    expect((a as { statusCode: number }).statusCode).toBe((b as { statusCode: number }).statusCode);
    expect((a as { messageKey?: string }).messageKey).toBe(
      (b as { messageKey?: string }).messageKey,
    );
  });

  it("lists only the caller's own cards", async () => {
    const { mandates } = await listOwnMandates(mine);
    expect(mandates.map((m) => m.id)).toEqual([myMandate]);
  });
});
