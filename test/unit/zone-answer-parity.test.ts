import { describe, expect, it } from "vitest";
import { matchZone, type MatchableZone } from "../../src/services/shipping/zone-match.js";
import { resolveZone, type ZoneCandidate } from "../../src/services/commerce/tax/zone-resolver.js";

/**
 * "Which zone is this address in" has ONE answer (#879).
 *
 * Two implementations of that question live in this product — the shipping
 * matcher and the tax resolver — and they disagreed about whether a postcode
 * pattern is scoped by the zone's countries. Only one of them had written the
 * rule down:
 *
 * > A zone that names countries only applies inside them, whatever else matches.
 *
 * The shipping side did not, and `postcode` is the TOP of its ladder, so a
 * Paris zone (`{countryCodes: ["FR"], postcodePatterns: ["75***"]}`) matched an
 * Italian destination whose zip is `75100` — Matera — and BEAT the correct
 * Italy zone. The customer's shipping was then quoted from the French rate,
 * while their VAT came from the Italian zone, because the tax module scoped its
 * own answer correctly. One address, two countries, in one order.
 *
 * ## What this file can and cannot compare
 *
 * The two models are not the same shape and should not be forced to be: tax
 * zones carry `priority` and an `isDefault` catch-all; shipping zones carry
 * divisions and the customs-union flag. What IS shared is three dimensions —
 * countries, regions, postcodes — and the question of whether a zone applies at
 * all. So the corpus below is written in the shared subset, and each case is
 * asserted against BOTH resolvers.
 *
 * 🔴 Postcodes are the one place the shared subset needs care: tax matches by
 * PREFIX (`startsWith`) and shipping by a glob (`75***`). Each case therefore
 * carries both spellings of the same intent, and a case whose two spellings do
 * not mean the same thing is a broken case rather than a finding.
 */

interface Case {
  name: string;
  /** The shared zone definition — countries, regions, and the postcode intent. */
  zone: { countryCodes: string[]; regionCodes: string[]; postcodePrefix: string | null };
  address: { countryCode: string; regionCode: string | null; postcode: string | null };
  /** Whether the zone applies to the address at all. */
  applies: boolean;
  why: string;
}

const CASES: Case[] = [
  {
    name: "the Matera case — a French postcode pattern and an Italian address",
    zone: { countryCodes: ["FR"], regionCodes: [], postcodePrefix: "75" },
    address: { countryCode: "IT", regionCode: "IT-77", postcode: "75100" },
    applies: false,
    why: "75100 is Matera; the zone names France, so it does not reach Italy",
  },
  {
    name: "the same zone, inside its own country",
    zone: { countryCodes: ["FR"], regionCodes: [], postcodePrefix: "75" },
    address: { countryCode: "FR", regionCode: null, postcode: "75001" },
    applies: true,
    why: "Paris, in France — the zone's whole purpose",
  },
  {
    name: "a zone naming NO country still reaches across them",
    zone: { countryCodes: [], regionCodes: [], postcodePrefix: "75" },
    address: { countryCode: "IT", regionCode: null, postcode: "75100" },
    applies: true,
    why: "an unscoped postcode zone is how a cross-country zone is spelled, deliberately",
  },
  {
    name: "a country zone, a destination in another country",
    zone: { countryCodes: ["IT"], regionCodes: [], postcodePrefix: null },
    address: { countryCode: "FR", regionCode: null, postcode: "75001" },
    applies: false,
    why: "the plain case both sides always agreed on",
  },
  {
    name: "a region zone inside its country",
    zone: { countryCodes: ["IT"], regionCodes: ["IT-25"], postcodePrefix: null },
    address: { countryCode: "IT", regionCode: "IT-25", postcode: "20100" },
    applies: true,
    why: "Lombardy",
  },
  {
    name: "a region code that matches while the country does not",
    zone: { countryCodes: ["IT"], regionCodes: ["IT-25"], postcodePrefix: null },
    address: { countryCode: "SM", regionCode: "IT-25", postcode: "47890" },
    applies: false,
    why: "San Marino is not Italy, whatever the region string says",
  },
  {
    name: "a postcode zone inside its country, with a region that does not match",
    zone: { countryCodes: ["IT"], regionCodes: ["IT-25"], postcodePrefix: "00" },
    address: { countryCode: "IT", regionCode: "IT-62", postcode: "00184" },
    applies: true,
    why: "Rome by postcode — the postcode is the more specific instrument and it is in scope",
  },
];

function shippingZone(c: Case): MatchableZone {
  return {
    id: "shipping",
    countryCodes: c.zone.countryCodes,
    regionCodes: c.zone.regionCodes,
    // The glob spelling of the same intent as the tax prefix.
    postcodePatterns: c.zone.postcodePrefix ? [`${c.zone.postcodePrefix}*`] : [],
    divisionIds: [],
    matchesUnion: false,
    sortOrder: 0,
  };
}

function taxZone(c: Case): ZoneCandidate {
  return {
    id: "tax",
    key: "tax",
    countryCodes: c.zone.countryCodes,
    regionCodes: c.zone.regionCodes,
    postcodePrefixes: c.zone.postcodePrefix ? [c.zone.postcodePrefix] : [],
    priority: 0,
    // No catch-all: a default zone answers "default" for everything and would
    // make every case below applicable on the tax side, which is agreement
    // reached by refusing to measure.
    isDefault: false,
  };
}

describe("the shipping matcher and the tax resolver answer one question the same way (#879)", () => {
  it.each(CASES)("$name", (c) => {
    const shipping = matchZone([shippingZone(c)], {
      countryCode: c.address.countryCode,
      regionCode: c.address.regionCode,
      postcode: c.address.postcode,
      isUnionMember: false,
      divisionPath: null,
    });
    const tax = resolveZone([taxZone(c)], {
      countryCode: c.address.countryCode,
      regionCode: c.address.regionCode,
      postcode: c.address.postcode,
    });

    expect(shipping !== null, `shipping disagrees — ${c.why}`).toBe(c.applies);
    expect(tax !== null, `tax disagrees — ${c.why}`).toBe(c.applies);
  });

  it("the corpus exercises both answers, so agreement is not agreement on one row", () => {
    // A corpus of all-true cases is satisfied by a resolver that returns a
    // match for everything, which is exactly the defect seen from the other
    // side.
    expect(CASES.some((c) => c.applies)).toBe(true);
    expect(CASES.some((c) => !c.applies)).toBe(true);
    expect(CASES.filter((c) => c.zone.postcodePrefix !== null).length).toBeGreaterThanOrEqual(4);
  });

  it("the rule is written down on BOTH sides now, not only on the one that had it", () => {
    // The defect was never that one behaviour is self-evidently right. It was
    // one product holding two answers, with the reasoning recorded in one
    // place — so the repair includes the sentence.
    const RULE = /only applies inside them/;
    for (const file of [
      "src/services/shipping/zone-match.ts",
      "src/services/commerce/tax/zone-resolver.ts",
    ]) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const source = require("node:fs").readFileSync(file, "utf8") as string;
      expect(RULE.test(source), `${file} does not state the country-scoping rule`).toBe(true);
    }
  });
});
