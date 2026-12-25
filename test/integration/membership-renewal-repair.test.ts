import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import {
  buildRenewalWorld,
  DAY,
  gateway,
  moneyTaken,
  NOW,
  removeFakeGateway,
  type RenewalWorld,
} from "../helpers/renewal-world.js";

const { prisma } = await import("../helpers/db.js");
const { attemptRenewal, sweepRenewals } =
  await import("../../src/services/membership/renewal.service.js");
const { sweepSubscriptionLifecycle } =
  await import("../../src/services/membership/subscription.service.js");
const notifyModule = await import("../../src/services/notifications/notify.js");
const loggerModule = await import("../../src/lib/logger.js");
const settingResolution = await import("../../src/services/settings/setting-resolution.js");
const quota = await import("../../src/services/membership/quota.service.js");
const { nextCharge } = await import("../../src/services/membership/next-charge.js");
const { applyCustomerGroup } = await import("../../src/services/membership/grant.service.js");
const { periodKeyFor } = await import("../../src/services/membership/renewal.service.js");

/**
 * The renewal run's repairs (#11): what it must refuse before money, and what
 * it must still do after a failure. Each test is named for its finding.
 */
describe("membership renewal repairs (#11)", () => {
  let world: RenewalWorld;
  let notify: MockInstance<typeof notifyModule.notify>;

  beforeEach(async () => {
    world = await buildRenewalWorld();
    notify = vi
      .spyOn(notifyModule, "notify")
      .mockResolvedValue({ accepted: 1, duplicates: 0, skipped: [], notEnqueued: 0, failed: 0 });
  });
  afterEach(() => {
    removeFakeGateway();
    vi.restoreAllMocks();
  });

  const sent = (key: string) => notify.mock.calls.filter((call) => call[0] === key);

  it("🔴 F-156: a plan that lost its term is not charged, and nothing is claimed", async () => {
    await prisma.membershipPlan.update({
      where: { id: world.planId },
      // The constraint allows no term only on a metered plan: a plan edited
      // from time to quota is how a renewing member's plan "loses its term".
      data: {
        volumeType: "QUOTA",
        termUnit: null,
        termCount: null,
        quotaAmount: 5,
        quotaUnit: "downloads",
      },
    });

    const result = await attemptRenewal(world.subscriptionId, NOW);

    expect(result.claimed).toBe(false);
    expect(gateway.charges, "a member was charged for a plan with no term").toHaveLength(0);
    expect(await prisma.subscriptionChargeAttempt.count()).toBe(0);
    const row = await prisma.subscription.findUniqueOrThrow({
      where: { id: world.subscriptionId },
    });
    expect(row.endsAt?.toISOString()).toBe(world.endsAt.toISOString());
  });

  it("🔴 F-157: the default schedule reaches the last attempt and its message inside the grace", async () => {
    gateway.outcome = { kind: "soft_decline", reason: "insufficient_funds" };
    const graceDays = 14;

    // The member lapses: the lifecycle sweep opens the grace from the end date.
    await sweepSubscriptionLifecycle(NOW);
    const graceEndsAt = new Date(world.endsAt.getTime() + graceDays * DAY);

    let at = NOW;
    for (let n = 1; n <= 4; n += 1) {
      const result = await attemptRenewal(world.subscriptionId, at);
      expect(result.claimed, `attempt ${n} was never made`).toBe(true);
      expect(
        at.getTime(),
        `attempt ${n} falls after the grace ended on ${graceEndsAt.toISOString()}`,
      ).toBeLessThanOrEqual(graceEndsAt.getTime());
      const row = await prisma.subscriptionChargeAttempt.findFirstOrThrow({
        where: { subscriptionId: world.subscriptionId, attemptNumber: n },
      });
      if (row.nextAttemptAt) at = row.nextAttemptAt;
    }

    expect(sent("membership.charge_failed")).toHaveLength(3);
    expect(sent("membership.charge_failed_final"), "the final message never went out").toHaveLength(
      1,
    );
    expect(gateway.charges).toHaveLength(4);
    // Nothing ran the sweep again past the grace.
    expect(await sweepRenewals(graceEndsAt)).toMatchObject({ attempted: 0 });
  });

  it("🔴 F-157: a configured schedule longer than the grace extends the grace, it is not cut", async () => {
    await prisma.setting.create({
      data: {
        key: "membership_dunning_spacing_days",
        group: "commerce",
        label: "spacing",
        type: "TEXT",
        value: [10, 10, 10],
      },
    });
    gateway.outcome = { kind: "soft_decline", reason: "insufficient_funds" };

    let at = NOW;
    for (let n = 1; n <= 4; n += 1) {
      await sweepSubscriptionLifecycle(at);
      const result = await attemptRenewal(world.subscriptionId, at);
      expect(result.claimed, `attempt ${n} was never made: the member lapsed first`).toBe(true);
      const row = await prisma.subscriptionChargeAttempt.findFirstOrThrow({
        where: { subscriptionId: world.subscriptionId, attemptNumber: n },
      });
      if (row.nextAttemptAt) at = row.nextAttemptAt;
    }

    const sub = await prisma.subscription.findUniqueOrThrow({
      where: { id: world.subscriptionId },
    });
    expect(sub.status).toBe("ACTIVE");
    expect(sub.graceEndsAt!.getTime()).toBeGreaterThanOrEqual(at.getTime());
    expect(sent("membership.charge_failed_final")).toHaveLength(1);
  });

  // --- F-155: a crash after a charge ----------------------------------------

  const MINUTE = 60_000;

  /** The state the old code left after a crash between the two writes. */
  async function attemptRow(outcome: "SUCCEEDED" | "PENDING", attemptedAt: Date) {
    const key = `sub:${world.subscriptionId}:period:${periodKeyFor(world.endsAt)}:attempt:1`;
    await prisma.subscriptionChargeAttempt.create({
      data: {
        subscriptionId: world.subscriptionId,
        periodKey: periodKeyFor(world.endsAt),
        attemptNumber: 1,
        outcome,
        amountMinor: 12000,
        currencyCode: "EUR",
        mandateId: world.mandateId,
        idempotencyKey: key,
        attemptedAt,
        ...(outcome === "SUCCEEDED" ? { answeredAt: attemptedAt, providerRef: "pi_ok" } : {}),
      },
    });
    gateway.seen.set(key, { kind: "succeeded", providerRef: "pi_ok", status: "succeeded" });
    return key;
  }

  const endOf = async () =>
    (await prisma.subscription.findUniqueOrThrow({ where: { id: world.subscriptionId } })).endsAt!;

  it("🔴 F-155: an attempt left SUCCEEDED while the end never moved is completed by the sweep", async () => {
    await attemptRow("SUCCEEDED", new Date(NOW.getTime() - 5 * MINUTE));

    const summary = await sweepRenewals(NOW);

    expect(
      (await endOf()).getTime(),
      "the member paid and the end date never moved",
    ).toBeGreaterThan(world.endsAt.getTime());
    expect(gateway.charges, "completing a paid renewal must not charge again").toHaveLength(0);
    expect(summary.succeeded).toBe(1);
    expect(sent("membership.renewed")).toHaveLength(1);
  });

  it("🔴 F-155: a PENDING attempt with no answer is retried with the SAME key after the stale window", async () => {
    const key = await attemptRow("PENDING", new Date(NOW.getTime() - 31 * MINUTE));

    await sweepRenewals(NOW);

    expect(gateway.charges.map((c) => c.idempotencyKey)).toEqual([key]);
    expect(moneyTaken(), "the member was charged twice").toBe(1);
    expect((await endOf()).getTime()).toBeGreaterThan(world.endsAt.getTime());
    const row = await prisma.subscriptionChargeAttempt.findFirstOrThrow({
      where: { subscriptionId: world.subscriptionId },
    });
    expect(row.outcome).toBe("SUCCEEDED");
    expect(await prisma.subscriptionChargeAttempt.count()).toBe(1);
  });

  it("F-155: a PENDING attempt still inside the stale window is left alone", async () => {
    await attemptRow("PENDING", new Date(NOW.getTime() - 5 * MINUTE));
    await sweepRenewals(NOW);
    expect(gateway.charges).toHaveLength(0);
    expect((await endOf()).getTime()).toBe(world.endsAt.getTime());
  });

  const HOUR = 60 * MINUTE;

  async function erroredFirstTry(taken = true) {
    if (taken) gateway.timeoutAfterCharge = true;
    else gateway.outcome = new Error("the gateway is down");
    await attemptRenewal(world.subscriptionId, NOW);
    const row = await prisma.subscriptionChargeAttempt.findFirstOrThrow({
      where: { subscriptionId: world.subscriptionId, attemptNumber: 1 },
    });
    expect(row.outcome).toBe("ERROR");
    expect(moneyTaken()).toBe(taken ? 1 : 0);
    return row;
  }

  it("🔴 F-155: an ERROR is asked again on the SAME row, an hour on, with the same key and nobody told", async () => {
    const failed = await erroredFirstTry();
    expect(failed.nextAttemptAt!.getTime()).toBe(NOW.getTime() + HOUR);
    expect(sent("membership.charge_failed"), "the member was told about our network").toHaveLength(
      0,
    );

    const again = await attemptRenewal(world.subscriptionId, failed.nextAttemptAt!);

    expect(again.outcome).toBe("SUCCEEDED");
    const keys = gateway.charges.map((c) => c.idempotencyKey);
    expect(keys).toHaveLength(2);
    expect(keys[1], "the second call used a new key").toBe(keys[0]);
    expect(moneyTaken(), "the member was charged twice").toBe(1);
    expect((await endOf()).getTime()).toBeGreaterThan(world.endsAt.getTime());
    expect(
      await prisma.subscriptionChargeAttempt.count(),
      "the second call used up an attempt number",
    ).toBe(1);
  });

  it("🔴 F-155: an error again inside the window stays silent and is asked an hour later", async () => {
    const failed = await erroredFirstTry(false);
    await attemptRenewal(world.subscriptionId, failed.nextAttemptAt!);
    const row = await prisma.subscriptionChargeAttempt.findFirstOrThrow();
    expect(row.outcome).toBe("ERROR");
    expect(row.nextAttemptAt!.getTime()).toBe(NOW.getTime() + 2 * HOUR);
    expect(sent("membership.charge_failed")).toHaveLength(0);
  });

  it("🔴 F-155: past 20 hours the same key is no longer trusted: a new attempt, a key of its own, an error logged", async () => {
    const failed = await erroredFirstTry();
    const logged = vi.spyOn(loggerModule.logger, "error");
    const late = new Date(NOW.getTime() + 21 * HOUR);

    await attemptRenewal(world.subscriptionId, late);

    const rows = await prisma.subscriptionChargeAttempt.findMany({
      orderBy: { attemptNumber: "asc" },
    });
    expect(rows.map((row) => row.attemptNumber)).toEqual([1, 2]);
    expect(rows[0]!.outcome).toBe("ERROR");
    expect(rows[1]!.idempotencyKey).not.toBe(failed.idempotencyKey);
    const keys = gateway.charges.map((c) => c.idempotencyKey);
    expect(keys[1], "the late call reused a key the gateway may have forgotten").not.toBe(keys[0]);
    expect(
      logged.mock.calls.some((call) => String(call[1]).includes("never answered")),
      "nothing told an operator to check the gateway",
    ).toBe(true);
  });

  it("🔴 F-155: an error whose next ask would pass 20 hours goes to the dunning schedule, and the member is told", async () => {
    const failed = await erroredFirstTry(false);
    const near = new Date(NOW.getTime() + 19.5 * HOUR);
    await prisma.subscriptionChargeAttempt.update({
      where: { id: failed.id },
      data: { nextAttemptAt: near },
    });

    await attemptRenewal(world.subscriptionId, near);

    const row = await prisma.subscriptionChargeAttempt.findFirstOrThrow({
      where: { attemptNumber: 1 },
    });
    expect(row.nextAttemptAt!.getTime()).toBeGreaterThanOrEqual(near.getTime() + DAY);
    expect(sent("membership.charge_failed")).toHaveLength(1);
  });

  it("🔴 F-155: a PENDING attempt older than 20 hours is closed as never answered, not asked with its old key", async () => {
    const key = await attemptRow("PENDING", new Date(NOW.getTime() - 21 * HOUR));
    const logged = vi.spyOn(loggerModule.logger, "error");

    await sweepRenewals(NOW);

    const rows = await prisma.subscriptionChargeAttempt.findMany({
      orderBy: { attemptNumber: "asc" },
    });
    expect(rows).toHaveLength(2);
    expect(rows[0]!.outcome).toBe("ERROR");
    expect(gateway.charges.map((c) => c.idempotencyKey)).not.toContain(key);
    expect(logged.mock.calls.some((call) => String(call[1]).includes("never answered"))).toBe(true);
  });

  it("🔴 F-155: a purchase of the same plan while the renewal was in flight does not swallow the renewal", async () => {
    await attemptRow("SUCCEEDED", new Date(NOW.getTime() - 5 * MINUTE));
    const attempt = await prisma.subscriptionChargeAttempt.findFirstOrThrow();
    const cycle = await prisma.subscriptionCycle.create({
      data: {
        subscriptionId: world.subscriptionId,
        cycleNumber: 1,
        periodKey: periodKeyFor(world.endsAt),
        periodStart: world.endsAt,
        periodEnd: new Date(world.endsAt.getTime() + 30 * DAY),
        netMinor: 12000,
        taxMinor: 0,
        grossMinor: 12000,
        currencyCode: "EUR",
      },
    });
    await prisma.subscriptionChargeAttempt.update({
      where: { id: attempt.id },
      data: { cycleId: cycle.id },
    });
    // The member bought the plan again, and the purchase moved the end by a term.
    const bought = new Date(world.endsAt.getTime() + 30 * DAY);
    await prisma.subscription.update({
      where: { id: world.subscriptionId },
      data: { endsAt: bought },
    });

    await sweepRenewals(NOW);

    expect(
      (await endOf()).getTime(),
      "the renewal was paid and nothing was given for it",
    ).toBeGreaterThan(bought.getTime());
    expect(
      (await prisma.subscriptionCycle.findUniqueOrThrow({ where: { id: cycle.id } })).status,
    ).toBe("PAID");
    expect(gateway.charges).toHaveLength(0);
    // Asked again, the sweep finds nothing left to apply.
    const after = (await endOf()).getTime();
    await sweepRenewals(NOW);
    expect((await endOf()).getTime()).toBe(after);
  });

  it("🔴 F-155: recording the success and moving the end are one transaction", async () => {
    const real = settingResolution.resolveSettingValue;
    let reads = 0;
    vi.spyOn(settingResolution, "resolveSettingValue").mockImplementation((key, ...rest) => {
      // The first read is the cycle's period (before the claim); the second is
      // the one that moves the end, after the money is taken.
      if (key === "membership_lapse_threshold_days" && ++reads === 2) {
        return Promise.reject(new Error("the process died here"));
      }
      return real(key, ...rest);
    });

    await expect(attemptRenewal(world.subscriptionId, NOW)).rejects.toThrow("died here");
    expect(moneyTaken()).toBe(1);

    const rows = await prisma.subscriptionChargeAttempt.findMany();
    const moved = (await endOf()).getTime() > world.endsAt.getTime();
    expect(
      rows.some((row) => row.outcome === "SUCCEEDED") && !moved,
      "an attempt was recorded as paid while the end date never moved",
    ).toBe(false);

    // The sweep after the stale window finishes the job with the same key.
    // The claim was stamped with the real clock, so the stale window is
    // measured from it.
    const claimedAt = (await prisma.subscriptionChargeAttempt.findFirstOrThrow()).attemptedAt;
    await sweepRenewals(new Date(claimedAt.getTime() + 31 * MINUTE));
    expect(moneyTaken(), "the member was charged twice").toBe(1);
    expect((await endOf()).getTime()).toBeGreaterThan(world.endsAt.getTime());
  });

  // --- F-160: the allowance is refilled -------------------------------------

  it("🔴 F-160: a renewal of a plan with both refills the allowance, and the ledger still reconciles", async () => {
    const both = await buildRenewalWorld({
      plan: { volumeType: "BOTH", quotaAmount: 10, quotaUnit: "downloads" },
    });
    await quota.consumeQuota({
      subscriptionId: both.subscriptionId,
      amount: 7,
      reason: "downloads",
    });
    expect((await quota.readBalance(both.subscriptionId)).remaining).toBe(3);

    const result = await attemptRenewal(both.subscriptionId, NOW);
    expect(result.outcome).toBe("SUCCEEDED");

    const balance = await quota.readBalance(both.subscriptionId);
    expect(balance.remaining, "the new period began with the old allowance").toBe(10);
    expect(await quota.derivedBalance(both.subscriptionId)).toBe(10);
    expect((await quota.reconcileQuota()).drift).toEqual([]);
    const rows = await prisma.membershipUsage.findMany({
      where: { subscriptionId: both.subscriptionId },
      orderBy: { occurredAt: "asc" },
    });
    expect(rows.map((row) => row.amount)).toEqual([-7, 7]);
  });

  it("F-160: a renewal with the allowance untouched writes no usage row", async () => {
    const both = await buildRenewalWorld({
      plan: { volumeType: "BOTH", quotaAmount: 10, quotaUnit: "downloads" },
    });
    await attemptRenewal(both.subscriptionId, NOW);
    expect(await prisma.membershipUsage.count()).toBe(0);
    expect((await quota.readBalance(both.subscriptionId)).remaining).toBe(10);
  });

  // --- F-158: the price a renewal charges ------------------------------------

  async function firstOrder(currency: string, shipTo?: Record<string, unknown>) {
    const order = await prisma.order.create({
      data: {
        orderNumber: `ORD-${currency}`,
        email: "a@example.com",
        organizationId: "org_root",
        currency,
        subtotalCents: 0,
        totalCents: 0,
        netCents: 0,
        vatCents: 0,
        consentDocVersion: "1.0",
        consentAcceptedAt: new Date(),
        ...(shipTo ? { shipTo: shipTo as never } : {}),
      },
    });
    await prisma.subscription.update({
      where: { id: world.subscriptionId },
      data: { orderId: order.id },
    });
  }

  it("🔴 F-158: the member's own price list is charged, not the product's raw field", async () => {
    const group = await prisma.customerGroup.create({
      data: { key: "members", name: "Members", sortOrder: 10 },
    });
    const list = await prisma.priceList.create({
      data: { key: "member-eur", name: "Member EUR", currencyCode: "EUR", groupId: group.id },
    });
    await prisma.entryPrice.create({
      data: {
        entryId: world.productId,
        currencyCode: "EUR",
        priceListId: list.id,
        amountMinor: 9000,
      },
    });
    await prisma.membershipPlan.update({
      where: { id: world.planId },
      data: { customerGroupId: group.id },
    });
    await applyCustomerGroup(prisma, world.userId, group.id);

    await attemptRenewal(world.subscriptionId, NOW);

    expect(gateway.charges.map((c) => c.amountMinor)).toEqual([9000]);
  });

  it("🔴 F-158: the currency is that of the first order, with the price authored in it", async () => {
    await prisma.currency.create({ data: { code: "USD", name: "US dollar", symbol: "$" } });
    await prisma.entryPrice.create({
      data: { entryId: world.productId, currencyCode: "USD", amountMinor: 13000 },
    });
    await firstOrder("USD");

    await attemptRenewal(world.subscriptionId, NOW);

    expect(gateway.charges).toMatchObject([{ amountMinor: 13000, currencyCode: "USD" }]);
  });

  it("🔴 F-158: with no currency on the product the instance's default is used, never a literal EUR", async () => {
    await prisma.currency.update({ where: { code: "EUR" }, data: { isDefault: false } });
    await prisma.currency.create({
      data: { code: "GBP", name: "Pound", symbol: "£", isDefault: true },
    });
    await prisma.entry.update({
      where: { id: world.productId },
      data: { data: { price_cents: 12000, product_kind: "SERVICE" } },
    });

    await attemptRenewal(world.subscriptionId, NOW);

    expect(gateway.charges).toMatchObject([{ amountMinor: 12000, currencyCode: "GBP" }]);
  });

  it("🔴 F-158: tax is worked out by the checkout's own code, from the place of the first order", async () => {
    const taxClass = await prisma.taxClass.create({
      data: { key: "standard", name: "Standard", isDefault: true },
    });
    const zone = await prisma.taxZone.create({
      data: { key: "world", name: "Everywhere", isDefault: true },
    });
    await prisma.taxRate.create({
      data: {
        taxClassId: taxClass.id,
        taxZoneId: zone.id,
        name: "VAT 22%",
        components: [{ key: "vat", percent: 22 }],
        validFrom: new Date("2020-01-01T00:00:00.000Z"),
      },
    });
    await firstOrder("EUR", {
      address1: "Via Roma 1",
      city: "Roma",
      zip: "00100",
      countryCode: "IT",
    });
    const { resolveRenewalPrice } = await import("../../src/services/membership/renewal-price.js");
    const sub = await prisma.subscription.findUniqueOrThrow({
      where: { id: world.subscriptionId },
    });

    const price = await resolveRenewalPrice({
      userId: world.userId,
      productEntryId: world.productId,
      firstOrderId: sub.orderId,
      at: NOW,
    });
    expect(price).toMatchObject({ currencyCode: "EUR" });
    expect(price!.taxMinor, "no tax was worked out").toBeGreaterThan(0);
    expect(price!.amountMinor).toBe(price!.netMinor + price!.taxMinor);

    await attemptRenewal(world.subscriptionId, NOW);
    expect(gateway.charges[0]!.amountMinor).toBe(price!.amountMinor);
    expect(
      (await nextCharge(world.userId, world.subscriptionId)).nextCharge.amountMinor,
      "the notice shows another figure than the charge",
    ).toBe(price!.amountMinor);
  });

  it("🔴 F-158: a price that cannot be resolved charges nothing", async () => {
    await prisma.entry.update({
      where: { id: world.productId },
      data: { data: { product_kind: "SERVICE" } },
    });
    const result = await attemptRenewal(world.subscriptionId, NOW);
    expect(result.claimed).toBe(false);
    expect(gateway.charges).toHaveLength(0);
    expect(await prisma.subscriptionChargeAttempt.count()).toBe(0);
  });

  it("🔴 F-158: the next charge is never a date in the past", async () => {
    // The membership ended yesterday and the sweep has not been round yet.
    const shown = (await nextCharge(world.userId, world.subscriptionId)).nextCharge;
    expect(
      shown.chargeAt!.getTime(),
      "a charge is promised for a day that has passed",
    ).toBeGreaterThanOrEqual(Date.now() - 1000);
  });
});
