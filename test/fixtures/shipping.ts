import { prisma } from "../../src/database/prisma.js";
import { shippingCarriers } from "../../src/services/shipping/reference-data.js";
import { syncReference } from "../helpers/reference.js";

/**
 * A shipping arrangement for tests that price a delivery (M71 T71.11).
 *
 * Three zones, three methods, six rates, and the manual carrier. The amounts
 * and the zone boundaries are the ones the old demo seed wrote, because the
 * tests that moved here assert them: the European Union ships free (its union
 * zone carries a rate of 0 — "the EU ships free" is data, T29.21), the United
 * Kingdom costs 4 000 or 2 500, and the rest of the world 6 000 or 4 000.
 * The names are this fixture's own, so a test finds a method through what
 * `shippingFixture()` returns, never by its title.
 *
 * A shop's real arrangement is the `shop` recipe's (T71.9); this one exists
 * only for tests, and a test that needs another states it itself.
 */

export const SHIPPING_FIXTURE = {
  express: { key: "express_courier", title: "Express courier", courier: "Express Carrier" },
  standard: { key: "standard_courier", title: "Standard courier", courier: "Standard Carrier" },
  pickup: { key: "private_pickup", title: "Pickup by appointment" },
  /** The countries the rest-of-world zone lists. */
  worldCountries: ["US", "CA", "AU", "AE", "JP", "CH", "SG", "HK"],
  /** Minor units, per zone, for the express and the standard courier. */
  rates: {
    union: { express: 0, standard: 0 },
    uk: { express: 4000, standard: 2500 },
    world: { express: 6000, standard: 4000 },
  },
} as const;

export interface ShippingFixture {
  zones: { union: string; uk: string; world: string };
  methods: { express: string; standard: string; pickup: string };
}

/** Write the arrangement above and return its ids. Run it on a reset database. */
export async function shippingFixture(): Promise<ShippingFixture> {
  const { express, standard, pickup, worldCountries, rates } = SHIPPING_FIXTURE;
  const union = await prisma.shippingZone.create({
    data: { name: "European Union", matchesUnion: true, countryCodes: [], sortOrder: 0 },
  });
  const uk = await prisma.shippingZone.create({
    data: { name: "United Kingdom", countryCodes: ["GB"], sortOrder: 1 },
  });
  const world = await prisma.shippingZone.create({
    data: { name: "Rest of the world", countryCodes: [...worldCountries], sortOrder: 2 },
  });

  const home = { deliveryType: "HOME_DELIVERY" as const };
  const expressMethod = await prisma.shippingMethod.create({
    data: { ...express, ...home, description: "One to three business days.", sortOrder: 0 },
  });
  const standardMethod = await prisma.shippingMethod.create({
    data: { ...standard, ...home, description: "Three to six business days.", sortOrder: 1 },
  });
  const pickupMethod = await prisma.shippingMethod.create({
    data: {
      ...pickup,
      description: "Collected in person, by appointment.",
      deliveryType: "PRIVATE_PICKUP",
      requiresAddress: false,
      requiresPickupLocation: true,
      producesShipment: false,
      chargesRate: false,
      sortOrder: 2,
    },
  });

  await prisma.shippingRate.createMany({
    data: (["union", "uk", "world"] as const).flatMap((zone) => {
      const zoneId = { union, uk, world }[zone].id;
      return [
        { methodId: expressMethod.id, zoneId, amountMinor: rates[zone].express },
        { methodId: standardMethod.id, zoneId, amountMinor: rates[zone].standard },
      ];
    }),
  });
  await syncReference(shippingCarriers);

  return {
    zones: { union: union.id, uk: uk.id, world: world.id },
    methods: { express: expressMethod.id, standard: standardMethod.id, pickup: pickupMethod.id },
  };
}
