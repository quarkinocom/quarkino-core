import { beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * The two #842 arms that no endpoint scenario can reach (wave 3, W3.14).
 *
 * ## Why they need their own file
 *
 * `updateCampaignForAdmin` and `updateCarrierAdmin` keep their read — one
 * returns `before` for the audit diff, the other merges `existing.credentials`
 * into the write — so the read cannot be folded into the write the way the
 * deletes' pre-checks were. That leaves the write's own `P2025` arm reachable
 * **only when the row disappears between the read and the write**, which is a
 * state no sequential request can produce: the read answers first, every time.
 *
 * The raced endpoint versions of this (campaigns S1c, carriers S0) assert the
 * useful property — every answer is one the route documents — but they are
 * **not** guards for the arm. Measured: breaking the campaign arm made S1c fail
 * on one run and pass on the next, because whether any PATCH gets past its read
 * before the DELETE commits is a matter of scheduling. A test that reproduces
 * sometimes reports the defect as fixed most of the time.
 *
 * ## So the interleaving is FORCED, not raced
 *
 * The repository read is wrapped so that it deletes the row on its way back.
 * That is exactly the state a real loser is in — row read, row gone, write about
 * to run — and it is deterministic, which is the whole point.
 *
 * 🔴 The mock delegates to the real read rather than fabricating a row. A
 * hand-made return value would let this pass against a service that had stopped
 * reading anything at all.
 */

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/services/notifications/notify.js", () => ({
  notify: vi.fn().mockResolvedValue(undefined),
}));

const campaignRepo = await vi.importActual<
  typeof import("../../src/repositories/catalog/campaign.repository.js")
>("../../src/repositories/catalog/campaign.repository.js");
const carrierRepo = await vi.importActual<
  typeof import("../../src/repositories/shipping/carrier.repository.js")
>("../../src/repositories/shipping/carrier.repository.js");

const hooks = vi.hoisted(() => ({
  afterCampaignRead: vi.fn(),
  afterCarrierRead: vi.fn(),
  afterCouponRead: vi.fn(),
}));

vi.mock("../../src/repositories/catalog/campaign.repository.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../src/repositories/catalog/campaign.repository.js")
  >("../../src/repositories/catalog/campaign.repository.js");
  return {
    ...actual,
    findCampaignById: async (id: string) => {
      const row = await actual.findCampaignById(id);
      await hooks.afterCampaignRead(id);
      return row;
    },
  };
});

vi.mock("../../src/repositories/coupon/coupon.repository.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../src/repositories/coupon/coupon.repository.js")
  >("../../src/repositories/coupon/coupon.repository.js");
  return {
    ...actual,
    findCouponById: async (id: string, organizationId: string) => {
      const row = await actual.findCouponById(id, organizationId);
      await hooks.afterCouponRead(id);
      return row;
    },
  };
});

vi.mock("../../src/repositories/shipping/carrier.repository.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../src/repositories/shipping/carrier.repository.js")
  >("../../src/repositories/shipping/carrier.repository.js");
  return {
    ...actual,
    findCarrierById: async (id: string) => {
      const row = await actual.findCarrierById(id);
      await hooks.afterCarrierRead(id);
      return row;
    },
  };
});

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { updateCampaignForAdmin } =
  await import("../../src/services/commerce/campaign-admin.service.js");
const { updateCouponForAdmin } = await import("../../src/services/coupon/coupon-admin.service.js");
const { createCoupon } = await import("../../src/repositories/coupon/coupon.repository.js");
const { updateCarrierAdmin } = await import("../../src/services/shipping/carrier.service.js");

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

describe("a row that vanishes between the read and the write (#842)", () => {
  beforeEach(async () => {
    await resetDatabase();
    hooks.afterCampaignRead.mockReset();
    hooks.afterCarrierRead.mockReset();
    hooks.afterCouponRead.mockReset();
  });

  it("🔴 F-487: the coupon update answers `coupon.not_found`, not a raw P2025", async () => {
    const created = await createCoupon({
      organizationId: "org_root",
      code: `VANISH${Date.now()}`,
      rules: [{ type: "PERCENTAGE", config: { percent: 10 } }],
    });
    hooks.afterCouponRead.mockImplementation(async (id: string) => {
      await prisma.coupon.delete({ where: { id } });
    });

    await expect(
      updateCouponForAdmin(created.id, { description: "x" }, "org_root"),
    ).rejects.toMatchObject({ statusCode: 404, messageKey: "coupon.not_found" });
  });

  it("the campaign update answers `campaign.not_found`, not a raw P2025", async () => {
    const created = await campaignRepo.createCampaign({
      key: `vanish-${Date.now()}`,
      name: "Vanishing",
      discountKind: "PERCENT",
      value: 1000,
    });
    // The loser's exact state: the read succeeded, and the row is gone before
    // the write reaches the database.
    hooks.afterCampaignRead.mockImplementation(async (id: string) => {
      await prisma.campaign.delete({ where: { id } });
    });

    await expect(updateCampaignForAdmin(created.id, { name: "Renamed" })).rejects.toMatchObject({
      statusCode: 404,
      messageKey: "campaign.not_found",
    });
  });

  it("the carrier update answers `shipping.carrier_not_found`, not a raw P2025", async () => {
    const created = await carrierRepo.createCarrier({
      key: `dhl-${Date.now()}`,
      name: "DHL",
      providerKey: "manual",
    });
    // The update locks the row and reads it under the lock (F-484), so there is no longer a window
    // between a read and a write: a row that is gone is the locked read's own `null`.
    await prisma.shippingCarrier.delete({ where: { id: created.id } });

    await expect(updateCarrierAdmin(created.id, { name: "Renamed" })).rejects.toMatchObject({
      statusCode: 404,
      messageKey: "shipping.carrier_not_found",
    });
  });

  it("is not vacuous: without the delete, the same call succeeds", () => {
    // The clause that tells "the arm answered" apart from "the service refuses
    // this input for some other reason". Both cases above would pass against a
    // service that threw 404 unconditionally.
    return (async () => {
      const created = await campaignRepo.createCampaign({
        key: `intact-${Date.now()}`,
        name: "Intact",
        discountKind: "PERCENT",
        value: 1000,
      });
      const { after } = await updateCampaignForAdmin(created.id, { name: "Renamed" });
      expect(after.name).toBe("Renamed");
      expect(hooks.afterCampaignRead).toHaveBeenCalled();
    })();
  });
});
