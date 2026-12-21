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
});
