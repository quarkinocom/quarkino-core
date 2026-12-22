import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
const { bustCurrencyCache } = await import("../../../src/services/currency/currency.service.js");

/**
 * GET /admin/shipping/methods/{id} — F-496: the order of a method's rate rules, read back.
 *
 * Rate rules compose in order and most of them SET the fee, so a rule placed after another erases it.
 * The read shows the fee after each rule for a sample parcel and flags the rule that forgets what the
 * ones above it built. It is a flag and not a refusal: stored lists stay valid.
 */
let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
  await bustCurrencyCache();
});

describe("GET /admin/shipping/methods/{id} — F-496: the fee after each rule", () => {
  it("🔴 S1 200 — a rate that follows another and forgets it is flagged, with the fee after each rule", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const method = await prisma.shippingMethod.create({
      data: {
        key: "stacked",
        title: "Stacked",
        deliveryType: "HOME_DELIVERY",
        rules: [
          { type: "flat", config: { amountMinor: 1000 } },
          { type: "handling_fee", config: { amountMinor: 200 } },
          { type: "flat", config: { amountMinor: 500 } },
        ],
      },
    });
    const res = await app.inject({
      method: "GET",
      url: `/admin/shipping/methods/${method.id}`,
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    const preview = res.json().rulesPreview as {
      rules: { type: string; feeAfterMinor: number | null; replacesRunningFee: boolean }[];
    };
    expect(preview.rules.map((r) => [r.type, r.feeAfterMinor, r.replacesRunningFee])).toEqual([
      ["flat", 1000, false],
      ["handling_fee", 1200, false],
      ["flat", 500, true],
    ]);
  });
});
