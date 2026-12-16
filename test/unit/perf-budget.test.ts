import { describe, expect, it } from "vitest";
import {
  buildBenchRecord,
  classify,
  isGreat,
  isTrustworthy,
  MIN_SUCCESS_RATE,
  pickP95,
  successRateOf,
  targetForTier,
} from "../../scripts/perf/budget.js";

describe("perf budget — targets & classify", () => {
  it("has stricter targets for lower (infra/read) tiers", () => {
    expect(targetForTier(0).good).toBeLessThan(targetForTier(2).good);
    expect(targetForTier(1).good).toBe(50);
    expect(targetForTier(99).good).toBe(100); // unknown tier → global default
  });

  it("classifies p95 as pass / warn / fail against the tier target", () => {
    // tier 1 good=50, warn ceiling = 75
    expect(classify(30, 1)).toBe("pass");
    expect(classify(50, 1)).toBe("pass");
    expect(classify(60, 1)).toBe("warn");
    expect(classify(80, 1)).toBe("fail");
  });

  it("flags 'great' only under the stricter bar", () => {
    expect(isGreat(30, 1)).toBe(true); // ≤ 30
    expect(isGreat(45, 1)).toBe(false); // between great(30) and good(50)
  });
});

describe("perf budget — p95 selection & record shape", () => {
  it("prefers a real p95, else p97_5 as a conservative stand-in", () => {
    expect(pickP95({ p95: 40, p97_5: 55 })).toBe(40);
    expect(pickP95({ p97_5: 55, p90: 30 })).toBe(55);
    expect(pickP95({ p90: 30 })).toBe(30);
  });

  it("builds a record with verdict + great derived from the measured p95", () => {
    const record = buildBenchRecord({
      id: "GET /content/{typeKey}",
      tier: 1,
      latency: { p50: 12, p90: 28, p97_5: 44, p99: 60, mean: 15 },
      rps: 4200,
      commit: "abc1234",
      date: "2026-08-15T00:00:00.000Z",
      seedProfile: "500-entries",
    });
    expect(record.p95).toBe(44); // from p97_5
    expect(record.verdict).toBe("pass"); // 44 ≤ good(50)
    expect(record.great).toBe(false); // 44 > great(30)
    expect(record.rps).toBe(4200);
    expect(record.target).toEqual({ good: 50, great: 30 });
  });
});

/**
 * 🔴 The guard that existed and was never fed (#762).
 *
 * `isTrustworthy` and `MIN_SUCCESS_RATE` shipped with the module; nothing ever
 * computed `successRate`, so it was always `undefined` and the check always
 * passed. It surfaced when the harness learnt to mint an admin session — the
 * case it exists for, because a session the route rejects answers 403 in
 * microseconds and reports an excellent p95 for an endpoint nobody reached.
 */
describe("perf budget — did this run measure the endpoint or the refusal", () => {
  it("counts every non-2xx against the run", () => {
    expect(successRateOf({ requests: { total: 1000 }, non2xx: 0 })).toBe(1);
    expect(successRateOf({ requests: { total: 1000 }, non2xx: 1000 })).toBe(0);
    expect(successRateOf({ requests: { total: 1000 }, non2xx: 5 })).toBe(0.995);
  });

  it("reports nothing rather than 100% when no request was sampled", () => {
    // A zero-request run is an unknown, not a perfect one; `undefined` is what
    // `isTrustworthy` treats as "no opinion".
    expect(successRateOf({ requests: { total: 0 } })).toBeUndefined();
    expect(successRateOf({})).toBeUndefined();
  });

  it("refuses a run that was mostly errors, and accepts one just above the floor", () => {
    expect(isTrustworthy({ successRate: 0 })).toBe(false);
    expect(isTrustworthy({ successRate: MIN_SUCCESS_RATE - 0.001 })).toBe(false);
    expect(isTrustworthy({ successRate: MIN_SUCCESS_RATE })).toBe(true);
    expect(isTrustworthy({ successRate: 1 })).toBe(true);
  });

  it("still has no opinion when the rate was never measured", () => {
    // The state the harness was in for its whole life before #762: the field is
    // absent, so the check cannot fire. Kept explicit so that reading this test
    // tells you the guard is only as good as the wiring.
    expect(isTrustworthy({})).toBe(true);
  });

  it("an all-403 admin run is exactly the shape that must be refused", () => {
    const rate = successRateOf({ requests: { total: 4000 }, non2xx: 4000 });
    expect(rate).toBe(0);
    expect(isTrustworthy({ successRate: rate })).toBe(false);
  });
});
