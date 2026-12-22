import { describe, expect, it } from "vitest";
import { previewRules } from "./rate-preview.js";

describe("🔴 F-496: the fee after each rule, for a sample parcel", () => {
  const EUR = { code: "EUR", minorUnit: 2 };

  it("shows the running fee, and flags a rate rule that forgets what the ones above it built", () => {
    const preview = previewRules(
      [
        { type: "flat", config: { amountMinor: 1000 } },
        { type: "handling_fee", config: { amountMinor: 200 } },
        { type: "flat", config: { amountMinor: 500 } },
      ],
      EUR,
    );
    expect(preview.rules.map((r) => r.feeAfterMinor)).toEqual([1000, 1200, 500]);
    expect(preview.rules.map((r) => r.replacesRunningFee)).toEqual([false, false, true]);
    expect(preview.sample).toMatchObject({ weightGrams: 1000, subtotalMinor: 10_000 });
  });

  it("does not flag the first rate, a gate, or a surcharge", () => {
    const preview = previewRules(
      [
        { type: "weight_range", config: { maxGrams: 5000 } },
        { type: "per_item", config: { amountMinor: 300 } },
        { type: "free_over_threshold", config: { thresholdMinor: 999_999 } },
      ],
      EUR,
    );
    expect(preview.rules.map((r) => [r.kind, r.feeAfterMinor, r.replacesRunningFee])).toEqual([
      ["gate", null, false],
      ["rate", 300, false],
      ["rate", 300, false],
    ]);
  });
});
