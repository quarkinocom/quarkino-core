import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import {
  buildRenewalWorld,
  gateway,
  moneyTaken,
  NOW,
  removeFakeGateway,
  type RenewalWorld,
} from "../helpers/renewal-world.js";

const { prisma } = await import("../helpers/db.js");
const { attemptRenewal, sweepRenewals } =
  await import("../../src/services/membership/renewal.service.js");
const { issueMissingCycleInvoices } =
  await import("../../src/services/membership/cycle.service.js");
const { readOwnSubscription } =
  await import("../../src/services/membership/subscription.service.js");
const { listSubscriptionsFor } = await import("../../src/services/membership/grant.service.js");
const notifyModule = await import("../../src/services/notifications/notify.js");
const { actor } = await import("../helpers/renewal-world.js");

/**
 * A renewal cycle (F-159): every renewal records its number, its period, its
 * amount and each attempt's state, and issues one invoice when it is paid. No
 * order is created.
 */
describe("renewal cycles (#11 F-159)", () => {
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

  const cycles = () =>
    prisma.subscriptionCycle.findMany({
      where: { subscriptionId: world.subscriptionId },
      orderBy: { cycleNumber: "asc" },
      include: { attempts: { orderBy: { attemptNumber: "asc" } }, document: true },
    });

  it("🔴 F-159: a paid renewal records a PAID cycle and issues one invoice with no order", async () => {
    const result = await attemptRenewal(world.subscriptionId, NOW);
    expect(result.outcome).toBe("SUCCEEDED");

    const [cycle, ...rest] = await cycles();
    expect(rest).toHaveLength(0);
    expect(cycle).toMatchObject({
      cycleNumber: 1,
      status: "PAID",
      grossMinor: 12000,
      currencyCode: "EUR",
      orderId: null,
    });
    expect(cycle!.periodStart.toISOString()).toBe(world.endsAt.toISOString());
    expect(cycle!.periodEnd.getTime()).toBe(result.renewedUntil!.getTime());
    expect(cycle!.attempts.map((a) => a.outcome)).toEqual(["SUCCEEDED"]);

    expect(cycle!.document, "no invoice was issued for a paid renewal").not.toBeNull();
    expect(cycle!.document).toMatchObject({
      kind: "INVOICE",
      orderId: null,
      grossMinor: 12000,
      currency: "EUR",
      buyerEmail: "a@example.com",
    });
    expect(await prisma.order.count(), "a renewal must not create an order").toBe(0);
  });

  it("🔴 F-159: a replayed renewal issues one invoice, once", async () => {
    await attemptRenewal(world.subscriptionId, NOW);
    await attemptRenewal(world.subscriptionId, NOW);
    await sweepRenewals(NOW);
    await sweepRenewals(NOW);
    expect(await prisma.legalDocument.count({ where: { kind: "INVOICE" } })).toBe(1);
    expect(await prisma.subscriptionCycle.count()).toBe(1);
    expect(moneyTaken()).toBe(1);
  });

  it("🔴 F-159: a failed renewal records a FAILED cycle with each attempt, and no invoice", async () => {
    gateway.outcome = { kind: "hard_decline", reason: "account_closed" };
    await attemptRenewal(world.subscriptionId, NOW);

    const [cycle] = await cycles();
    expect(cycle).toMatchObject({ cycleNumber: 1, status: "FAILED", documentId: null });
    expect(cycle!.attempts.map((a) => a.outcome)).toEqual(["HARD_DECLINE"]);
    expect(await prisma.legalDocument.count()).toBe(0);
  });

  it("🔴 F-159: a retried cycle is one cycle with every attempt, paid by the last", async () => {
    gateway.outcome = { kind: "soft_decline", reason: "insufficient_funds" };
    await attemptRenewal(world.subscriptionId, NOW);
    const first = await prisma.subscriptionChargeAttempt.findFirstOrThrow();
    expect((await cycles())[0]).toMatchObject({ status: "OPEN" });

    gateway.outcome = { kind: "succeeded", providerRef: "pi_ok", status: "succeeded" };
    await attemptRenewal(world.subscriptionId, first.nextAttemptAt!);

    const all = await cycles();
    expect(all).toHaveLength(1);
    expect(all[0]!.status).toBe("PAID");
    expect(all[0]!.attempts.map((a) => a.outcome)).toEqual(["SOFT_DECLINE", "SUCCEEDED"]);
    expect(await prisma.legalDocument.count()).toBe(1);
  });

  it("🔴 F-159: the cycles are numbered per subscription, one after the other", async () => {
    await attemptRenewal(world.subscriptionId, NOW);
    const sub = await prisma.subscription.findUniqueOrThrow({
      where: { id: world.subscriptionId },
    });
    await attemptRenewal(world.subscriptionId, new Date(sub.endsAt!.getTime() + 1000));

    const all = await cycles();
    expect(all.map((c) => c.cycleNumber)).toEqual([1, 2]);
    expect(all.map((c) => c.status)).toEqual(["PAID", "PAID"]);
    expect(new Set(all.map((c) => c.document!.documentNumber)).size).toBe(2);
  });

  it("🔴 F-159: an invoice that cannot be issued does not undo the renewal; operators are told and the sweep issues it later", async () => {
    const series = await prisma.numberingSeries.findMany();
    await prisma.numberingSeries.deleteMany();

    const result = await attemptRenewal(world.subscriptionId, NOW);
    expect(result.outcome).toBe("SUCCEEDED");
    const sub = await prisma.subscription.findUniqueOrThrow({
      where: { id: world.subscriptionId },
    });
    expect(sub.endsAt!.getTime()).toBeGreaterThan(world.endsAt.getTime());
    expect((await cycles())[0]).toMatchObject({ status: "PAID", documentId: null });
    expect(
      notify.mock.calls.filter((c) => c[0] === "membership.invoice_not_issued.ops"),
      "operators were not told",
    ).toHaveLength(1);

    await prisma.numberingSeries.createMany({ data: series.map(({ id: _id, ...row }) => row) });
    await sweepRenewals(NOW);
    expect((await cycles())[0]!.document).not.toBeNull();
    expect(moneyTaken()).toBe(1);
  });

  it("🔴 F-159: purchase cycles with no document of their own do not hide a renewal that is missing its invoice", async () => {
    const series = await prisma.numberingSeries.findMany();
    await prisma.numberingSeries.deleteMany();
    await attemptRenewal(world.subscriptionId, NOW);
    await prisma.numberingSeries.createMany({ data: series.map(({ id: _id, ...row }) => row) });
    // Three cycles a purchase paid: no period key, no document, paid EARLIER.
    for (let n = 0; n < 3; n += 1) {
      const order = await prisma.order.create({
        data: {
          orderNumber: `ORD-CYC-${n}`,
          email: "a@example.com",
          organizationId: "org_root",
          currency: "EUR",
          subtotalCents: 0,
          totalCents: 0,
          netCents: 0,
          vatCents: 0,
          consentDocVersion: "1.0",
          consentAcceptedAt: new Date(),
        },
      });
      await prisma.subscriptionCycle.create({
        data: {
          orderId: order.id,
          subscriptionId: world.subscriptionId,
          cycleNumber: 10 + n,
          periodStart: world.endsAt,
          periodEnd: world.endsAt,
          netMinor: 100,
          taxMinor: 0,
          grossMinor: 100,
          currencyCode: "EUR",
          status: "PAID",
          paidAt: new Date(NOW.getTime() - (n + 1) * 86_400_000),
        },
      });
    }

    const issued = await issueMissingCycleInvoices(2);

    expect(issued, "three purchases in front hid the renewal that was missing its invoice").toBe(1);
  });

  it("🔴 F-159: the member's own read and the operator's show the history, never the provider's reference", async () => {
    gateway.outcome = { kind: "soft_decline", reason: "insufficient_funds" };
    await attemptRenewal(world.subscriptionId, NOW);
    const first = await prisma.subscriptionChargeAttempt.findFirstOrThrow();
    gateway.outcome = { kind: "succeeded", providerRef: "pi_secret_ref", status: "succeeded" };
    await attemptRenewal(world.subscriptionId, first.nextAttemptAt!);

    const own = (await readOwnSubscription(world.userId, world.subscriptionId)).subscription;
    expect(own.renewals).toHaveLength(1);
    expect(own.renewals![0]).toMatchObject({
      cycleNumber: 1,
      status: "PAID",
      amountMinor: 12000,
      currencyCode: "EUR",
      attempts: [
        { attemptNumber: 1, outcome: "SOFT_DECLINE" },
        { attemptNumber: 2, outcome: "SUCCEEDED" },
      ],
    });
    expect(own.renewals![0]!.documentNumber).toMatch(/^INV-/);
    expect(JSON.stringify(own)).not.toContain("pi_secret_ref");

    const operator = await listSubscriptionsFor(actor, { userId: world.userId });
    expect(operator.subscriptions[0]!.renewals).toHaveLength(1);
    expect(JSON.stringify(operator)).not.toContain("pi_secret_ref");
  });
});
