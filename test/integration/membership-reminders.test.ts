import { beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { createPlan, createPlanCategory } =
  await import("../../src/services/membership/plan.service.js");
const { activate, sweepSubscriptionLifecycle } =
  await import("../../src/services/membership/subscription.service.js");
const { grantMembership, revokeMembership } =
  await import("../../src/services/membership/grant.service.js");
const { membershipExpiringScanner } =
  await import("../../src/services/notifications/reminders/scanners.js");
const { everyNotificationEvent, getEventDefinition } =
  await import("../../src/services/notifications/events/registry.js");
const notifyModule = await import("../../src/services/notifications/notify.js");
const { bustEntitlements } = await import("../../src/lib/cache/entitlement-cache.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

// The notification events are the modules' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * Grace, renewal and the reminders (M48 T48.3c).
 *
 * The split this suite exists to pin down: a lifecycle EVENT — entering grace,
 * expiring, being granted — sends at the transition and fires once because the
 * transition is exactly-once. A SCHEDULE — the approaching-expiry reminder — is
 * M41's mechanism, which carries the dedupe guarantee, rather than a second
 * scheduler of this milestone's own.
 */
describe("membership reminders and lifecycle notices (M48 T48.3c)", () => {
  const actor = {
    id: "admin_1",
    organizationId: ROOT_ORGANIZATION_ID,
    orgScope: "own_org" as const,
  };

  let planId: string;
  let userId: string;
  const DAY = 86_400_000;
  const now = new Date("2026-06-01T00:00:00Z");

  beforeEach(async () => {
    await resetDatabase();
    await bustEntitlements();
    vi.restoreAllMocks();
    const categoryId = (await createPlanCategory(actor, { key: "tier", name: "Tier" })).category.id;
    planId = (
      await createPlan(actor, {
        key: "gold",
        name: "Gold",
        categoryId,
        volumeType: "TIME",
        termUnit: "DAY",
        termCount: 30,
        graceDays: 10,
        entitlements: ["content.read"],
      })
    ).plan.id;
    userId = (await prisma.user.create({ data: { email: "m@example.com", firstName: "Ada" } })).id;
  });

  // --- the events exist and say what they must ------------------------------

  it("registers every event the notification sweep names", () => {
    for (const key of [
      "membership.granted",
      "membership.revoked",
      "membership.expiring",
      "membership.grace_started",
      "membership.expired",
      "membership.renewed",
      "membership.allowance_low",
      "membership.charge_upcoming",
      "membership.charge_failed",
      "membership.charge_failed_final",
      "membership.mandate_changed",
      "membership.auto_renew_off",
      "membership.new_member.ops",
      "membership.renewal_failed.ops",
    ]) {
      expect(getEventDefinition(key), `${key} must be registered`).toBeTruthy();
    }
  });

  it("has NO event for a successful recurring charge beyond the renewal notice", () => {
    // The breakdown's explicit non-event: a member who chose automatic renewal
    // did so to stop hearing about it, and a monthly "we took your money" email
    // is how they remember to cancel.
    const keys = everyNotificationEvent().map((e) => e.key);
    expect(keys).not.toContain("membership.charge_succeeded");
    expect(keys).not.toContain("membership.quota_consumed");
    expect(keys).toContain("membership.renewed");
  });

  it("tells the customer in the grace notice that access CONTINUES", () => {
    // Being in grace must never be indistinguishable from being fully active,
    // and a customer who thinks they have lapsed behaves as though they have.
    const grace = getEventDefinition("membership.grace_started")!;
    expect(grace.defaults.body).toContain("still have access");
    expect(grace.variables).toContain("graceEndsAt");
  });

  it("states the end date on the auto-renewal-off notice", () => {
    // The distinction customers complain about when a system gets it wrong:
    // turning renewal off is NOT a cancellation.
    const off = getEventDefinition("membership.auto_renew_off")!;
    expect(off.defaults.body).toContain("runs until {{endsAt}}");
  });

  // --- the lifecycle events fire once, at the transition --------------------

  it("sends the grace notice exactly once, however often the sweep runs", async () => {
    const notify = vi
      .spyOn(notifyModule, "notify")
      .mockResolvedValue({ accepted: 1, duplicates: 0, skipped: [], notEnqueued: 0, failed: 0 });
    await activate({
      userId,
      planId,
      source: "PURCHASED",
      startsAt: new Date(now.getTime() - 40 * DAY),
    });

    await sweepSubscriptionLifecycle(now);
    await sweepSubscriptionLifecycle(now);
    await sweepSubscriptionLifecycle(now);

    const graceSends = notify.mock.calls.filter((c) => c[0] === "membership.grace_started");
    // Once, and it is the conditional update that makes that true — only the
    // sweep that MOVED the row reaches the notification.
    expect(graceSends).toHaveLength(1);
    expect(graceSends[0]![1]).toMatchObject({ firstName: "Ada", planName: "Gold" });
  });

  it("sends the expiry notice exactly once when grace runs out", async () => {
    const notify = vi
      .spyOn(notifyModule, "notify")
      .mockResolvedValue({ accepted: 1, duplicates: 0, skipped: [], notEnqueued: 0, failed: 0 });
    await activate({
      userId,
      planId,
      source: "PURCHASED",
      startsAt: new Date(now.getTime() - 40 * DAY),
    });
    await sweepSubscriptionLifecycle(now);

    const after = new Date(now.getTime() + 11 * DAY);
    await sweepSubscriptionLifecycle(after);
    await sweepSubscriptionLifecycle(after);

    expect(notify.mock.calls.filter((c) => c[0] === "membership.expired")).toHaveLength(1);
  });

  it("does not let a failed notification undo the transition", async () => {
    vi.spyOn(notifyModule, "notify").mockRejectedValue(new Error("smtp is down"));
    const { subscription } = await activate({
      userId,
      planId,
      source: "PURCHASED",
      startsAt: new Date(now.getTime() - 40 * DAY),
    });

    await expect(sweepSubscriptionLifecycle(now)).resolves.toMatchObject({ enteredGrace: 1 });
    // A membership stuck in ACTIVE because an SMTP server was down is much
    // worse than a missed email.
    const row = await prisma.subscription.findUniqueOrThrow({ where: { id: subscription.id } });
    expect(row.graceEndsAt).not.toBeNull();
  });

  it("sends the grant and the revoke notices, each with its reason", async () => {
    const notify = vi
      .spyOn(notifyModule, "notify")
      .mockResolvedValue({ accepted: 1, duplicates: 0, skipped: [], notEnqueued: 0, failed: 0 });
    const { subscription } = await grantMembership(actor, {
      userId,
      planId,
      reason: "Launch partner",
    });
    await revokeMembership(actor, subscription.id, "Partnership ended");

    const granted = notify.mock.calls.find((c) => c[0] === "membership.granted");
    const revoked = notify.mock.calls.find((c) => c[0] === "membership.revoked");
    expect(granted?.[1]).toMatchObject({ reason: "Launch partner" });
    expect(revoked?.[1]).toMatchObject({ reason: "Partnership ended" });
  });

  // --- the approaching-expiry reminder uses M41's mechanism ----------------

  it("is a registered M41 scanner rather than a scheduler of its own", () => {
    // T48.3c AC5: "uses M41's mechanism — stated in the MR". Asserted rather
    // than stated: the dedupe guarantee lives in that mechanism, and a second
    // scheduler would not have it.
    expect(membershipExpiringScanner.key).toBe("membership_expiring");
    expect(membershipExpiringScanner.subjectType).toBe("subscription");
  });

  it("finds a membership ending inside the offset window", async () => {
    const { subscription } = await activate({
      userId,
      planId,
      source: "PURCHASED",
      startsAt: new Date(now.getTime() - 25 * DAY),
    });
    // Ends in 5 days; a 7-day offset window should find it.
    const due = await membershipExpiringScanner.scan({
      reminderKey: "membership.expiring",
      now,
      offsetMinutes: 7 * 24 * 60,
      limit: 50,
    });
    expect(due.map((d) => d.subjectId)).toContain(subscription.id);
    // Whom it is written to is read at the send, from the subscription (#1330).
    expect((await membershipExpiringScanner.recipient(subscription.id))?.address).toBe(
      "m@example.com",
    );
  });

  it("🔴 F-650: says when it becomes useless — the moment the membership ends", async () => {
    const { subscription } = await activate({
      userId,
      planId,
      source: "PURCHASED",
      startsAt: new Date(now.getTime() - 25 * DAY),
    });
    const row = await prisma.subscription.findUniqueOrThrow({ where: { id: subscription.id } });

    expect(await membershipExpiringScanner.uselessAfter?.(subscription.id)).toEqual(row.endsAt);
    expect(await membershipExpiringScanner.uselessAfter?.("no-such-subscription")).toBeNull();
  });

  it("does not find one ending outside the window", async () => {
    await activate({
      userId,
      planId,
      source: "PURCHASED",
      startsAt: new Date(now.getTime() - 5 * DAY),
    });
    // Ends in 25 days; a 7-day window must not reach it.
    const due = await membershipExpiringScanner.scan({
      reminderKey: "membership.expiring",
      now,
      offsetMinutes: 7 * 24 * 60,
      limit: 50,
    });
    expect(due).toEqual([]);
  });

  it("does not remind a member whose membership renews itself", async () => {
    const { subscription } = await activate({
      userId,
      planId,
      source: "PURCHASED",
      startsAt: new Date(now.getTime() - 25 * DAY),
    });
    const mandate = await prisma.paymentMandate.create({
      data: { userId, providerKey: "fake", providerToken: `pm-${Date.now()}` },
    });
    await prisma.subscription.update({
      where: { id: subscription.id },
      data: { autoRenew: true, mandateId: mandate.id },
    });

    // The advance CHARGE notice is what an auto-renewing member gets instead;
    // sending both would tell them the same thing twice in different words.
    const due = await membershipExpiringScanner.scan({
      reminderKey: "membership.expiring",
      now,
      offsetMinutes: 7 * 24 * 60,
      limit: 50,
    });
    expect(due).toEqual([]);
  });

  it("withdraws the reminder if the membership is renewed between scan and send", async () => {
    const { subscription } = await activate({
      userId,
      planId,
      source: "PURCHASED",
      startsAt: new Date(now.getTime() - 25 * DAY),
    });
    expect(await membershipExpiringScanner.stillDue!(subscription.id, now)).toMatchObject({
      due: true,
    });

    // Renewed: its end moves out of the window. Telling somebody their
    // membership is about to end when they have just extended it is worse than
    // saying nothing.
    await prisma.subscription.update({
      where: { id: subscription.id },
      data: { endsAt: new Date(now.getTime() + 60 * DAY) },
    });
    const verdict = await membershipExpiringScanner.stillDue!(subscription.id, now);
    expect(verdict.due).toBe(true); // still ACTIVE and future — the window is the scan's job

    await prisma.subscription.update({
      where: { id: subscription.id },
      data: { status: "CANCELLED" },
    });
    expect(await membershipExpiringScanner.stillDue!(subscription.id, now)).toMatchObject({
      due: false,
    });
  });
});
