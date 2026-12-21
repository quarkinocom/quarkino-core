import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
const { sweepSubscriptionLifecycle } =
  await import("../../src/services/membership/subscription.service.js");
const notifyModule = await import("../../src/services/notifications/notify.js");

/**
 * The renewal run's repairs (#11): what it must refuse before money, and what
 * it must still do after a failure. Each test is named for its finding.
 */
describe("membership renewal repairs (#11)", () => {
  let world: RenewalWorld;
  let notify: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    world = await buildRenewalWorld();
    notify = vi
      .spyOn(notifyModule, "notify")
      .mockResolvedValue({ accepted: 1, duplicates: 0, skipped: [], notEnqueued: 0 });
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
});
