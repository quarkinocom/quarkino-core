import { describe, expect, it } from "vitest";
import {
  effectivePriceMinor,
  priceDayKey,
  type PriceSubject,
} from "../../src/services/catalog/price-history.service.js";
import type { ResolvedCampaign } from "../../src/services/catalog/campaign.js";
import type { MoneyCurrency } from "../../src/lib/money/money.js";

/**
 * The pure half of the price fold (M55 T55.1b, #556).
 *
 * The MERGE lives in SQL and is tested against Postgres, because writing it
 * twice would give two answers to one question. What is pure — and therefore
 * tested here, exhaustively and fast — is the OBSERVATION: which civil day an
 * instant belongs to, and what a campaign makes the price.
 */

const EUR: MoneyCurrency = { code: "EUR", minorUnit: 2 };
const SUBJECT: PriceSubject = { entryId: "e1", typeKey: "product", termIds: ["t1"] };

function campaign(over: Partial<ResolvedCampaign> = {}): ResolvedCampaign {
  return {
    id: "c1",
    key: "summer",
    name: "Summer",
    discountKind: "PERCENT",
    value: 1000, // basis points — 10%
    currencyCode: null,
    scope: "ALL",
    targets: [],
    startsAt: null,
    endsAt: null,
    priority: 0,
    stackable: false,
    badgeLabel: null,
    ...over,
  };
}

describe("M55 T55.1b — which day a price observation belongs to (AC11)", () => {
  it("cuts the day in the report time zone, not at UTC midnight", () => {
    // 23:30 UTC is already tomorrow in Tehran. A bar cut on UTC would put the
    // evening's price change on the wrong day for every Iranian shop, which is
    // the same reason #534 gave the reports their own time zone.
    const at = new Date("2026-09-03T23:30:00.000Z");
    expect(priceDayKey(at, "UTC")).toBe("2026-09-03");
    expect(priceDayKey(at, "Asia/Tehran")).toBe("2026-09-04");
  });

  it("pads a single-digit month and day, so the key sorts as a date", () => {
    expect(priceDayKey(new Date("2026-01-05T12:00:00.000Z"), "UTC")).toBe("2026-01-05");
  });

  it("puts an instant just after local midnight on the new day", () => {
    const at = new Date("2026-09-03T20:31:00.000Z"); // 00:01 in Tehran (+03:30)
    expect(priceDayKey(at, "Asia/Tehran")).toBe("2026-09-04");
  });
});

describe("M55 T55.1b — what a campaign makes the price (AC5)", () => {
  it("returns the authored amount when no campaign applies", () => {
    // Not null, and not zero: "no sale" is a price equal to the list price, and
    // a missing figure here would leave the effective series full of holes that
    // a chart would read as gaps in trading.
    expect(effectivePriceMinor(1200, [], SUBJECT, EUR, new Date(), 9000)).toBe(1200);
  });

  it("applies a percentage campaign in basis points, with no float anywhere", () => {
    // 12.5% of 1200 is exactly 150. A float would make this 1049.9999…
    const at = new Date("2026-09-03T10:00:00.000Z");
    expect(effectivePriceMinor(1200, [campaign({ value: 1250 })], SUBJECT, EUR, at, 9000)).toBe(
      1050,
    );
  });

  it("ignores a campaign that has not started and one that has ended", () => {
    const at = new Date("2026-09-03T10:00:00.000Z");
    const future = campaign({ key: "future", startsAt: new Date("2026-10-01T00:00:00.000Z") });
    const past = campaign({ key: "past", endsAt: new Date("2026-09-01T00:00:00.000Z") });
    expect(effectivePriceMinor(1200, [future, past], SUBJECT, EUR, at, 9000)).toBe(1200);
  });

  it("ignores a campaign scoped to a content type the entry is not", () => {
    const at = new Date("2026-09-03T10:00:00.000Z");
    const other = campaign({ scope: "CONTENT_TYPE", targets: ["article"] });
    expect(effectivePriceMinor(1200, [other], SUBJECT, EUR, at, 9000)).toBe(1200);
  });

  it("applies a campaign scoped to a term the entry carries", () => {
    const at = new Date("2026-09-03T10:00:00.000Z");
    const onTerm = campaign({ scope: "TERM", targets: ["t1"], value: 5000 });
    expect(effectivePriceMinor(1200, [onTerm], SUBJECT, EUR, at, 9000)).toBe(600);
  });

  it("never goes below zero: a sum larger than the price is ignored, not taken to nothing (F-481)", () => {
    const at = new Date("2026-09-03T10:00:00.000Z");
    const huge = campaign({ discountKind: "FIXED", value: 99_999, currencyCode: "EUR" });
    expect(effectivePriceMinor(1200, [huge], SUBJECT, EUR, at, 9000)).toBe(1200);
    const exact = campaign({ discountKind: "FIXED", value: 1200, currencyCode: "EUR" });
    expect(
      effectivePriceMinor(1200, [exact], SUBJECT, EUR, at, 9000),
      "landing on zero is a free sale",
    ).toBe(0);
  });
});
