import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { resolveShippingOffers } from "../../src/services/shipping/shipping.service.js";
import { SHIPPING_FIXTURE, shippingFixture } from "../fixtures/shipping.js";
import { bustCurrencyCache } from "../../src/services/currency/currency.service.js";
import { composeFirstParty } from "../helpers/composition.js";

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * Shipping resolver, now the rule engine (M29 T29.21). The first block is the
 * PARITY test: the shipping fixture (the old demo seed's arrangement, value for
 * value) must produce the SAME offers and amounts as before this task — EU
 * free, UK/RoW at their old figures, pickup at 0. The
 * rest exercise the new zone precision, the rate rules and the tax class.
 */

async function seedCountries() {
  await prisma.country.createMany({
    data: [
      { code: "IT", name: "Italy", isEu: true },
      { code: "NL", name: "Netherlands", isEu: true },
      { code: "GB", name: "United Kingdom", isEu: false },
      { code: "US", name: "United States", isEu: false },
      { code: "IR", name: "Iran", isEu: false },
      { code: "XX", name: "Nowhere", isEu: false },
    ],
  });
}

async function seedEur() {
  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
  await bustCurrencyCache();
}

describe("shipping resolver parity (T29.21 AC1)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await seedCountries();
    await seedEur();
    await shippingFixture();
  });

  it("is free for an EU destination — every home offer at 0, from data", async () => {
    const { offers, pickup } = await resolveShippingOffers({ countryCode: "IT" });
    expect(offers.length).toBeGreaterThan(0);
    expect(offers.every((o) => o.amountMinor === 0)).toBe(true);
    expect(pickup).toHaveLength(1);
    expect(pickup[0]).toMatchObject({ amountMinor: 0, requiresPickupLocation: true });
  });

  it("charges the admin rate for the UK and Rest of World, unchanged", async () => {
    const uk = await resolveShippingOffers({ countryCode: "gb" }); // case-insensitive
    expect(uk.offers.every((o) => o.amountMinor > 0)).toBe(true);
    const { express, rates } = SHIPPING_FIXTURE;
    expect(uk.offers.find((o) => o.courier === express.courier)?.amountMinor).toBe(4000);
    expect(rates.uk.express).toBe(4000);

    const us = await resolveShippingOffers({ countryCode: "US" });
    expect(us.offers.find((o) => o.courier === express.courier)?.amountMinor).toBe(6000);
    expect(us.pickup).toHaveLength(1);
  });

  it("🔴 an instance with no currency takes a fee as entered, not unavailable (#1087)", async () => {
    // A CMS-only install has no currencies, and checkout prices its order in
    // ISO's "no currency" `XXX`. #1087 made a fee with no rate to the order
    // currency unavailable — right for a shop that HAS that currency, and a
    // shop-wide outage for one that has none: every rate looked foreign and
    // unconvertible, so no method was offered and every checkout was a 400.
    // The fee is taken as entered here, as the order's prices are.
    await prisma.currency.deleteMany({});
    await bustCurrencyCache();

    const us = await resolveShippingOffers({
      countryCode: "US",
      currency: { code: "XXX", minorUnit: 2 },
    });
    const express = us.offers.find((o) => o.courier === SHIPPING_FIXTURE.express.courier);
    expect(express).toMatchObject({ amountMinor: 6000, currencyCode: "XXX", approximate: false });
    expect(express).not.toHaveProperty("rateUsedAt");
  });

  it("returns pickup only for an unmodelled country (never throws, AC11)", async () => {
    const { offers, pickup } = await resolveShippingOffers({ countryCode: "XX" });
    expect(offers).toEqual([]);
    expect(pickup).toHaveLength(1);
  });

  it("states the EU's free shipping as two 0 rates, and carries no `isEuFree` policy", async () => {
    // The legacy seed's own idempotency went with it (M71 T71.11): installing
    // this arrangement twice is the `shop` recipe's to get right, and its AC5
    // asserts it.
    expect(await prisma.shippingZone.count()).toBe(3);
    expect(await prisma.shippingMethod.count()).toBe(3);
    expect(await prisma.shippingRate.count()).toBe(6); // union zone now has 0-rates
    const union = await prisma.shippingZone.findFirstOrThrow({ where: { matchesUnion: true } });
    const unionRates = await prisma.shippingRate.findMany({ where: { zoneId: union.id } });
    expect(unionRates.map((rate) => rate.amountMinor)).toEqual([0, 0]);
  });
});

describe("subdivision zones (T29.21 AC2/AC3)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await seedCountries();
    await seedEur();
  });

  async function method(key: string, rules: unknown = []) {
    return prisma.shippingMethod.create({
      data: { key, title: key, deliveryType: "HOME_DELIVERY", rules: rules as never },
    });
  }

  it("AC2 — a region-scoped zone offers only to its regions", async () => {
    // Alopeyk: Tehran (IR-07) and Alborz (IR-30) only.
    const zone = await prisma.shippingZone.create({
      data: { name: "Tehran+Karaj", countryCodes: [], regionCodes: ["IR-07", "IR-30"] },
    });
    const m = await method("alopeyk");
    await prisma.shippingRate.create({
      data: { methodId: m.id, zoneId: zone.id, amountMinor: 1500 },
    });

    const tehran = await resolveShippingOffers({ countryCode: "IR", regionCode: "IR-07" });
    expect(tehran.offers.find((o) => o.methodKey === "alopeyk")?.amountMinor).toBe(1500);

    const shiraz = await resolveShippingOffers({ countryCode: "IR", regionCode: "IR-14" });
    expect(shiraz.offers.find((o) => o.methodKey === "alopeyk")).toBeUndefined();
  });

  it("AC3 — a postcode zone beats an overlapping country zone", async () => {
    const country = await prisma.shippingZone.create({
      data: { name: "UK", countryCodes: ["GB"], sortOrder: 5 },
    });
    const postcode = await prisma.shippingZone.create({
      data: { name: "London", countryCodes: [], postcodePatterns: ["SW1*"], sortOrder: 1 },
    });
    const m = await method("courier");
    await prisma.shippingRate.createMany({
      data: [
        { methodId: m.id, zoneId: country.id, amountMinor: 4000 },
        { methodId: m.id, zoneId: postcode.id, amountMinor: 2000 },
      ],
    });

    const london = await resolveShippingOffers({
      countryCode: "GB",
      postcode: "SW1A 1AA",
    });
    const offer = london.offers.find((o) => o.methodKey === "courier");
    expect(offer?.amountMinor).toBe(2000); // postcode zone wins
    expect(offer?.zoneKey).toBe(postcode.id);
  });

  it("AC6 — a method with no rate for the matched zone is not offered", async () => {
    await prisma.shippingZone.create({ data: { name: "UK", countryCodes: ["GB"] } });
    await method("no_rate");
    const { offers } = await resolveShippingOffers({ countryCode: "GB" });
    expect(offers.find((o) => o.methodKey === "no_rate")).toBeUndefined();
  });
});
