import { beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * F-498 — a narrow zone must not hide the methods only a wider zone prices.
 *
 * Only the best-matching zone used to be asked for a method's rate, so a postcode zone made for one
 * island's surcharge removed every method it held no rate for. The destination now falls back down
 * the zones it is in, best first, to the first one that prices the method.
 */

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const fakeRedis = await vi.hoisted(async () =>
  (await import("../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { resolveShippingOffers } = await import("../../src/services/shipping/shipping.service.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");

await composeFirstParty();

describe("resolveShippingOffers — F-498: the next matching zone prices what the best one does not", () => {
  beforeEach(async () => {
    await resetDatabase();
    fakeRedis.store.clear();
    await prisma.country.create({ data: { code: "IT", name: "Italy", isEu: false } });
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    await bustCurrencyCache();
  });

  it("🔴 prices a method by the country zone when the island zone holds no rate for it", async () => {
    const country = await prisma.shippingZone.create({
      data: { name: "Italy", countryCodes: ["IT"], sortOrder: 1 },
    });
    const island = await prisma.shippingZone.create({
      data: { name: "Island", countryCodes: ["IT"], postcodePatterns: ["07*"], sortOrder: 0 },
    });
    const standard = await prisma.shippingMethod.create({
      data: { key: "standard", title: "Standard", deliveryType: "HOME_DELIVERY" },
    });
    const island_only = await prisma.shippingMethod.create({
      data: { key: "island_express", title: "Island express", deliveryType: "HOME_DELIVERY" },
    });
    await prisma.shippingRate.createMany({
      data: [
        { methodId: standard.id, zoneId: country.id, amountMinor: 600 },
        { methodId: island_only.id, zoneId: island.id, amountMinor: 1500 },
      ],
    });

    const island_offers = await resolveShippingOffers({ countryCode: "IT", postcode: "07100" });
    const byMethod = Object.fromEntries(island_offers.offers.map((o) => [o.methodId, o]));
    expect(byMethod[island_only.id]?.amountMinor).toBe(1500);
    expect(byMethod[island_only.id]?.zoneKey).toBe(island.id);
    expect(byMethod[standard.id]?.amountMinor, "the island zone hid the standard method").toBe(600);
    expect(byMethod[standard.id]?.zoneKey).toBe(country.id);

    // Off the island the country zone still prices the standard method.
    const mainland = await resolveShippingOffers({ countryCode: "IT", postcode: "00100" });
    expect(mainland.offers.find((o) => o.methodId === standard.id)?.amountMinor).toBe(600);
  });
});
