import { prisma } from "../../src/database/prisma.js";
import { taxClasses } from "../../src/services/commerce/tax/reference-data.js";
import { syncReference } from "../helpers/reference.js";

/**
 * One tax rule for tests that resolve a rate (M71 T71.11): the three classes
 * an install writes, a catch-all zone, and one 22% VAT rate on the standard
 * class, inclusive, effective from the epoch so every order resolves to it.
 *
 * It is the rule the old demo seed wrote, value for value, because the tests
 * that moved here assert it. A shop's own rule is the `shop` recipe's (T71.9),
 * built from the install's `vatRate`.
 */

export const TAX_FIXTURE = {
  zone: { key: "world", name: "All destinations" },
  rate: { name: "VAT 22%", components: [{ key: "vat", label: "VAT", percent: 22 }] },
} as const;

export interface TaxFixture {
  classId: string;
  zoneId: string;
  rateId: string;
}

/** Write the rule above and return its ids. Run it on a reset database. */
export async function taxFixture(): Promise<TaxFixture> {
  await syncReference(taxClasses);
  const standard = await prisma.taxClass.findUniqueOrThrow({ where: { key: "standard" } });
  const zone = await prisma.taxZone.create({
    data: { ...TAX_FIXTURE.zone, countryCodes: [], isDefault: true },
  });
  const rate = await prisma.taxRate.create({
    data: {
      taxClassId: standard.id,
      taxZoneId: zone.id,
      name: TAX_FIXTURE.rate.name,
      components: TAX_FIXTURE.rate.components.map((component) => ({ ...component })),
      validFrom: new Date("1970-01-01T00:00:00.000Z"),
    },
  });
  return { classId: standard.id, zoneId: zone.id, rateId: rate.id };
}
