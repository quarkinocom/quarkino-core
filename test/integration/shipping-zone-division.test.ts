import { beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * The wiring behind T54.6: a real address, a real tree, a real zone.
 *
 * The unit tests prove the arithmetic on injected values. What only the
 * database can show is that the division path is actually RESOLVED and reaches
 * the matcher — a matcher that scores a division perfectly against a path
 * nobody ever supplies is a feature that is green in tests and dead in the
 * product.
 *
 * It also pins the purity boundary from the other side: the query happens in
 * `shipping.service.ts`, once, at the edge, exactly where `Country.isEu` is
 * already resolved.
 */
const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { resolveShippingOffers } = await import("../../src/services/shipping/shipping.service.js");
const { createDivision } = await import("../../src/repositories/geo/division.repository.js");
const { shippingFixture } = await import("../fixtures/shipping.js");

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  await prisma.country.create({ data: { code: "IR", name: "Iran", isEu: false } });
  await shippingFixture();
});

/** Iran → Tehran province → Tehran city, so a zone can name a level above the address. */
async function tehran() {
  const country = await createDivision({ name: "Iran", level: "COUNTRY", countryCode: "IR" }, null);
  const province = await createDivision({ name: "Tehran", level: "PROVINCE" }, country);
  const city = await createDivision({ name: "Tehran City", level: "CITY" }, province);
  return { country, province, city };
}

/**
 * A zone that can ONLY be reached by naming a place, beside a plain country
 * zone for the same country.
 *
 * The division zone deliberately carries no `countryCodes`: a zone that also
 * matched at country level would win the comparison for the wrong reason, and
 * the AC 4 assertion — that a destination with no division is unchanged — would
 * pass with the fifth dimension doing nothing at all.
 */
async function zones(divisionIds: string[]) {
  const method = await prisma.shippingMethod.findFirstOrThrow({
    where: { deliveryType: "HOME_DELIVERY", chargesRate: true },
  });
  const byPlace = await prisma.shippingZone.create({
    data: { name: "Tehran province", countryCodes: [], divisionIds, sortOrder: 0 },
  });
  const byCountry = await prisma.shippingZone.create({
    data: { name: "Iran", countryCodes: ["IR"], divisionIds: [], sortOrder: 0 },
  });
  await prisma.shippingRate.createMany({
    data: [
      { zoneId: byPlace.id, methodId: method.id, amountMinor: 1234, currencyCode: "EUR" },
      { zoneId: byCountry.id, methodId: method.id, amountMinor: 9999, currencyCode: "EUR" },
    ],
  });
  return { method };
}

describe("a zone that names a place, end to end (M54 T54.6)", () => {
  it("resolves the division path and quotes the zone that names an ANCESTOR", async () => {
    const { province, city } = await tehran();
    const { method } = await zones([province.id]);

    // The address is on a CITY; the zone names the province above it. A prefix
    // comparison answers it — and 1234 rather than 9999 is the whole proof that
    // the path was resolved and reached the matcher.
    const quoted = await resolveShippingOffers({
      countryCode: "IR",
      divisionId: city.id,
      subtotalMinor: 10000,
    });
    const offer = quoted.offers.find((o) => o.methodId === method.id);
    expect(offer?.amountMinor).toBe(1234);
  });

  it("AC4 — the same request with no division resolves to the ordinary country zone", async () => {
    const { province } = await tehran();
    const { method } = await zones([province.id]);

    // The regression an address written before M54 would otherwise find in
    // production: nothing about the fifth dimension may apply when there is no
    // division to read.
    const quoted = await resolveShippingOffers({ countryCode: "IR", subtotalMinor: 10000 });
    const offer = quoted.offers.find((o) => o.methodId === method.id);
    expect(offer?.amountMinor).toBe(9999);
  });

  it("a division id the tree does not have degrades to today's matching, never an error", async () => {
    const { province } = await tehran();
    const { method } = await zones([province.id]);

    // A saved address can name a place an operator has since removed. That must
    // narrow the quote, not fail the checkout.
    const quoted = await resolveShippingOffers({
      countryCode: "IR",
      divisionId: "no-such-division",
      subtotalMinor: 10000,
    });
    expect(quoted.offers.find((o) => o.methodId === method.id)?.amountMinor).toBe(9999);
  });

  it("existing zones are untouched: `division_ids` defaults empty", async () => {
    await tehran();
    const seeded = await prisma.shippingZone.findMany({
      where: { divisionIds: { isEmpty: true } },
    });
    // Every zone the seed wrote predates M54 and must still match exactly as it
    // did — which an empty array guarantees, because it can never satisfy the
    // new comparison.
    expect(seeded.length).toBeGreaterThan(0);
  });
});
