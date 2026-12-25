import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import {
  buildRenewalWorld,
  DAY,
  gateway,
  NOW,
  removeFakeGateway,
  type RenewalWorld,
} from "../helpers/renewal-world.js";

const { prisma } = await import("../helpers/db.js");
const { attemptRenewal, sweepRenewals } =
  await import("../../src/services/membership/renewal.service.js");
const priceModule = await import("../../src/services/membership/renewal-price.js");
const { authoriseMandate } = await import("../../src/services/membership/mandate.service.js");
const { attachMandate, activate } =
  await import("../../src/services/membership/subscription.service.js");
const { nextCharge } = await import("../../src/services/membership/next-charge.js");
const { replaceMandate } = await import("../../src/services/membership/mandate.service.js");
const { transitionOrder } = await import("../../src/services/order/workflow/transition.service.js");
const { Money } = await import("../../src/lib/money/money.js");
const notifyModule = await import("../../src/services/notifications/notify.js");

/**
 * What the member and the operators are told about a membership (#11: F-234,
 * F-525): one test per event, each seen failing before the send existed.
 */
describe("membership notices (#11)", () => {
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
  const euro = async (minor: number, locale = "en") =>
    Money.of(minor, {
      code: "EUR",
      minorUnit: 2,
      symbol: "€",
      symbolPosition: "BEFORE",
    } as never).format(locale);

  /** The renewal is `days` away and nothing has been charged yet. */
  async function renewingIn(days: number) {
    await prisma.subscription.update({
      where: { id: world.subscriptionId },
      data: { endsAt: new Date(NOW.getTime() + days * DAY) },
    });
  }

  // --- membership.charge_upcoming ------------------------------------------

  it("🔴 F-234: the member hears of a charge at the lead time, with the amount formatted", async () => {
    await renewingIn(2);
    const { nextCharge: due } = await nextCharge(world.userId, world.subscriptionId, NOW);
    expect(due.amountMinor).toBeGreaterThan(0);

    await sweepRenewals(NOW);

    const [call] = sent("membership.charge_upcoming");
    expect(call, "nobody was told a charge was coming").toBeDefined();
    expect(call![1]).toMatchObject({
      firstName: "Ada",
      planName: "Gold",
      amount: await euro(due.amountMinor!),
      chargeAt: new Date(NOW.getTime() + 2 * DAY).toISOString().slice(0, 10),
      card: expect.stringContaining("4242"),
    });
    // Not a charge: the sweep only told them.
    expect(gateway.charges).toHaveLength(0);
  });

  it("F-234: once per period — the same dedupe key however often the sweep runs", async () => {
    await renewingIn(2);
    await sweepRenewals(NOW);
    await sweepRenewals(new Date(NOW.getTime() + DAY));
    const keys = sent("membership.charge_upcoming").map(
      (c) => (c[2] as { dedupeKey: string }).dedupeKey,
    );
    expect(keys.length).toBeGreaterThanOrEqual(1);
    expect(new Set(keys).size, "a second period-key would be a second notice").toBe(1);
  });

  async function addMember(n: number) {
    const user = await prisma.user.create({ data: { email: `m${n}@example.com`, firstName: "M" } });
    const authorised = await authoriseMandate({
      userId: user.id,
      providerKey: "fake",
      providerRef: "pi_present",
      reference: `ref-m${n}`,
      currencyCode: "EUR",
    });
    const { subscription } = await activate({
      userId: user.id,
      planId: world.planId,
      source: "PURCHASED",
      startsAt: new Date(NOW.getTime() - 28 * DAY),
    });
    await prisma.subscription.update({
      where: { id: subscription.id },
      data: {
        autoRenew: true,
        mandateId: authorised!.mandate.id,
        endsAt: new Date(NOW.getTime() + 2 * DAY + n * 1000),
      },
    });
    return subscription.id;
  }

  it("🔴 F-234: on a day with more members than a page, every one of them is told", async () => {
    await renewingIn(2);
    const ids = [world.subscriptionId, await addMember(1), await addMember(2), await addMember(3)];

    await sweepRenewals(NOW, 2);

    const told = new Set(
      sent("membership.charge_upcoming").map(
        (c) => (c[2] as { dedupeKey: string }).dedupeKey.split("-")[1],
      ),
    );
    expect(
      ids.filter((id) => !told.has(id.slice(0, id.length))).length,
      "members past the first page were never told",
    ).toBe(0);
  });

  it("🔴 F-234: a member already told for this period is not priced again", async () => {
    await renewingIn(2);
    const end = new Date(NOW.getTime() + 2 * DAY);
    const key = `membership.charge_upcoming-${world.subscriptionId}-${end.toISOString().slice(0, 10)}`;
    await prisma.notificationDelivery.create({
      data: {
        eventKey: "membership.charge_upcoming",
        channelType: "smtp",
        audience: "USER",
        recipient: "a@example.com",
        userId: world.userId,
        dedupeKey: `membership.charge_upcoming:USER:email:a@example.com:en:${key}`,
      },
    });
    const priced = vi.spyOn(priceModule, "resolveRenewalPrice");

    await sweepRenewals(NOW);

    expect(priced, "a member who had been told was priced again").not.toHaveBeenCalled();
    expect(sent("membership.charge_upcoming")).toHaveLength(0);
  });

  it("F-234: not before the lead time, not for a membership that does not renew, not for a dead card", async () => {
    await renewingIn(10);
    await sweepRenewals(NOW);
    expect(sent("membership.charge_upcoming")).toHaveLength(0);

    await renewingIn(2);
    await prisma.subscription.update({
      where: { id: world.subscriptionId },
      data: { autoRenew: false },
    });
    await sweepRenewals(NOW);
    expect(sent("membership.charge_upcoming")).toHaveLength(0);

    await prisma.subscription.update({
      where: { id: world.subscriptionId },
      data: { autoRenew: true },
    });
    await prisma.paymentMandate.update({
      where: { id: world.mandateId },
      data: { status: "REVOKED", revokedAt: new Date() },
    });
    await sweepRenewals(NOW);
    expect(sent("membership.charge_upcoming")).toHaveLength(0);
  });

  it("F-234: the lead time is a setting", async () => {
    await prisma.setting.create({
      data: {
        key: "membership_charge_notice_days",
        group: "commerce",
        label: "notice",
        type: "NUMBER",
        value: 10,
      },
    });
    await renewingIn(8);
    await sweepRenewals(NOW);
    expect(sent("membership.charge_upcoming")).toHaveLength(1);
  });

  // --- membership.mandate_changed ------------------------------------------

  it("🔴 F-234: a card attached to a membership tells the member", async () => {
    await prisma.subscription.update({
      where: { id: world.subscriptionId },
      data: { mandateId: null, autoRenew: false },
    });
    await attachMandate(world.userId, world.subscriptionId, world.mandateId);
    const [call] = sent("membership.mandate_changed");
    expect(call, "an attached card was not announced").toBeDefined();
    expect(call![1]).toMatchObject({ firstName: "Ada", card: expect.stringContaining("4242") });
  });

  it("🔴 F-234: a replaced card tells the member, naming the new one", async () => {
    await replaceMandate(world.userId, {
      providerKey: "fake",
      providerRef: "pi_second",
      replaces: world.mandateId,
    });
    expect(sent("membership.mandate_changed")).toHaveLength(1);
  });

  it("🔴 F-234: a card that becomes unusable tells the member", async () => {
    gateway.outcome = { kind: "hard_decline", reason: "account_closed" } as never;
    await attemptRenewal(world.subscriptionId, NOW);
    expect(
      sent("membership.mandate_changed"),
      "a card the gateway closed was not announced",
    ).toHaveLength(1);
  });

  // --- membership.new_member.ops -------------------------------------------

  it("🔴 F-234: operators are told when a membership is bought", async () => {
    const type = await prisma.contentType.findFirstOrThrow({ where: { key: "product" } });
    const other = await prisma.membershipPlanCategory.create({
      data: { key: "extra", name: "Extra" },
    });
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Silver",
        slug: "silver",
        status: "PUBLISHED",
        data: { price_cents: 5000, currency: "EUR", product_kind: "SERVICE" },
      },
    });
    await prisma.membershipPlan.create({
      data: {
        key: "silver",
        name: "Silver",
        categoryId: other.id,
        volumeType: "TIME",
        termUnit: "MONTH",
        termCount: 1,
        productEntryId: entry.id,
      },
    });
    const order = await prisma.order.create({
      data: {
        orderNumber: "NEW-1",
        email: "a@example.com",
        userId: world.userId,
        organizationId: "org_root",
        stateKey: "pending_payment",
        currency: "EUR",
        subtotalCents: 5000,
        totalCents: 5000,
        netCents: 4098,
        vatCents: 902,
        paymentIntentId: "pi_NEW-1",
        lines: {
          create: [
            {
              productEntryId: entry.id,
              title: "Silver",
              unitPriceCents: 5000,
              netCents: 4098,
              taxCents: 902,
              taxClassKey: "standard",
              kind: "SERVICE",
            },
          ],
        },
      },
    });

    await transitionOrder(order.id, "paid", { kind: "system", reason: "test" });

    const [call] = sent("membership.new_member.ops");
    expect(call, "operators were not told").toBeDefined();
    expect(call![1]).toMatchObject({ planName: "Silver", customerEmail: "a@example.com" });
  });

  // --- F-525 ----------------------------------------------------------------

  it("🔴 F-525: the failed-charge message carries the amount with its currency, in the member's locale", async () => {
    await prisma.user.update({ where: { id: world.userId }, data: { locale: "fa" } });
    gateway.outcome = { kind: "soft_decline", reason: "insufficient_funds" };
    await attemptRenewal(world.subscriptionId, NOW);

    const [call] = sent("membership.charge_failed");
    const attempt = await prisma.subscriptionChargeAttempt.findFirstOrThrow({
      where: { subscriptionId: world.subscriptionId },
    });
    expect(call![1]).toMatchObject({ amount: await euro(attempt.amountMinor, "fa") });
    expect((call![1] as { amount: string }).amount).not.toBe(String(attempt.amountMinor));
    expect((call![1] as { amount: string }).amount).toContain("€");
  });
});
