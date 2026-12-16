import { describe, expect, it } from "vitest";
import {
  buildOrderRulesSnapshot,
  jurisdictionsFromSnapshot,
  type OrderSupplySnapshot,
} from "../../../src/services/order/order-rules-snapshot.js";
import type {
  TaxContext,
  TaxSnapshot,
} from "../../../src/services/commerce/tax/tax-context.service.js";

/**
 * The supplies of a mixed order on its frozen rules (#1316).
 */

const tax = (supplyKind: TaxSnapshot["supplyKind"], countryCode: string, percent: number) =>
  ({
    supplyKind,
    place: {
      countryCode,
      regionCode: null,
      postcode: null,
      basisUsed: "destination",
      reason: "basis",
    },
    zone: { key: countryCode.toLowerCase(), level: "country" },
    rates: { default: [{ key: "vat", percent, compound: false, kind: "ADD_ON" }] },
  }) as unknown as TaxSnapshot;

const supply = (snapshot: TaxSnapshot): OrderSupplySnapshot => ({
  supplyKind: snapshot.supplyKind,
  netMinor: 10000,
  taxMinor: 2200,
  grossMinor: 12200,
  breakdown: [],
  tax: snapshot,
});

const build = (supplies: OrderSupplySnapshot[]) =>
  buildOrderRulesSnapshot({
    currency: { code: "EUR", minorUnit: 2 },
    taxContext: {
      behavior: "INCLUSIVE",
      rounding: "per_line",
      discountTreatment: "before_tax",
      snapshot: tax("PHYSICAL", "IT", 22),
    } as unknown as TaxContext,
    supplies,
    priceContext: {
      priceListId: null,
      group: null,
      campaigns: [],
      baseCurrency: { code: "EUR" },
    } as never,
    shippingBasis: "proportional",
    workflowVersion: 1,
    couponCodes: [],
  });

describe("an order's supplies on its rules snapshot", () => {
  it("are recorded only where there is more than one: `tax` is all of a single supply", () => {
    expect(build([])?.supplies).toBeUndefined();
    expect(build([supply(tax("DIGITAL", "IT", 22))])?.supplies).toBeUndefined();
    expect(
      build([supply(tax("PHYSICAL", "IT", 22)), supply(tax("DIGITAL", "FR", 20))])?.supplies?.map(
        (each) => each.supplyKind,
      ),
    ).toEqual(["PHYSICAL", "DIGITAL"]);
  });

  it("each jurisdiction a mixed order was taxed in is listed, once", () => {
    const mixed = build([
      supply(tax("PHYSICAL", "IT", 22)),
      supply(tax("DIGITAL", "FR", 20)),
      supply(tax("SERVICE", "FR", 20)),
    ]);
    expect(
      jurisdictionsFromSnapshot(mixed).map((row) => [row.countryCode, row.components[0]?.percent]),
    ).toEqual([
      ["IT", 22],
      ["FR", 20],
    ]);
    // An order taxed as one supply reads as it always did.
    expect(jurisdictionsFromSnapshot(build([])).map((row) => row.countryCode)).toEqual(["IT"]);
  });
});
