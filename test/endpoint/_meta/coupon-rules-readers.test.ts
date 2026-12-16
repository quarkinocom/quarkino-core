import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { functionBlocks } from "./function-blocks.js";
import { withoutComments } from "./org-scope-predicates.js";

/**
 * Who reads `Coupon.rules`, written down where the next person will look (#830).
 *
 * ## The sentence this file exists for
 *
 * > RETAINED for one release as a fallback and read by NOTHING
 *
 * That was the column's own schema comment, and it was false. `resolveRules`
 * falls back to it whenever the coupon's rulebook has no published version —
 * which is every coupon created through `POST /admin/coupons`, because a fresh
 * rulebook has no published version until somebody publishes one.
 *
 * The comment is what made `PATCH /admin/coupons/{id} { rules }` look harmless
 * from the other side: a write to a dead column is a no-op worth shrugging at,
 * and a write to a live one that is silently preferred away is a 50% discount
 * that outlives the decision to make it 5%.
 *
 * ## What this pins, and why it is not a test of behaviour
 *
 * AC6: **a future "the column is dead, drop it" has to be a failing test rather
 * than an outage.** Every read of `Coupon.rules` is listed below with what it
 * does. Deleting the column means deleting these readers, and then the rows here
 * name functions that no longer exist — which fails, loudly, in the change that
 * proposes the deletion rather than in production a release later.
 *
 * The engine's own `coupon.rules` is listed too, and classified as NOT the
 * column: it reads its own injected input shape. Leaving it out would be the
 * more dangerous omission — the next reader greps the same string, finds three
 * hits this file does not mention, and concludes the file is stale.
 */

/** `<file>::<function>` → what it does with the column. */
const READERS: Record<string, string> = {
  "src/services/coupon/coupon-cart.service.ts::resolveRules":
    "THE COLUMN, and the reason it is alive: the fallback when the coupon's rulebook has no " +
    "published version. Every coupon made through POST /admin/coupons is in that state until " +
    "somebody publishes.",
  "src/services/coupon/coupon-cart.service.ts::applyCouponToCart":
    "THE COLUMN, on the apply path, under the same condition — `inForce ? version : coupon.rules`.",
  "src/services/coupon/redemption.service.ts::claimCouponRedemption":
    "THE COLUMN, when the redemption carries no frozen version: `version?.rules ?? coupon.rules`.",
  "src/services/coupon/engine.ts::evaluateCoupon":
    "NOT the column — the engine's own injected input shape, which is a pure argument and never a " +
    "database row. It reads `coupon.rules` three times inside one function.",
};

const PATTERN = /\bcoupon\??\.rules\b/g;

function sourceFiles(): string[] {
  return execFileSync("git", ["ls-files", "src/**/*.ts"], { encoding: "utf8" })
    .split("\n")
    .filter((path) => path.endsWith(".ts") && !path.endsWith(".test.ts"));
}

/** Comments are stripped: this file's own prose quotes the expression. */
const code = withoutComments;

function sweep(): string[] {
  const keys: string[] = [];
  for (const file of sourceFiles()) {
    const source = readFileSync(file, "utf8");
    if (!PATTERN.test(source)) continue;
    PATTERN.lastIndex = 0;
    for (const fn of functionBlocks(source)) {
      if (code(fn.source).match(PATTERN)) keys.push(`${file}::${fn.name}`);
    }
  }
  return [...new Set(keys)];
}

describe("the readers of Coupon.rules are written down", () => {
  it("finds them at all", () => {
    // The guard on the guard: a matcher that stopped matching would make both
    // directions below vacuously true, and the column would look unread again —
    // which is the exact false belief this file exists to prevent.
    expect(
      sweep().length,
      "nothing reads `coupon.rules` — check the matcher first",
    ).toBeGreaterThan(2);
  });

  it("classifies every one of them", () => {
    const unlisted = sweep().filter((key) => !(key in READERS));
    expect(
      unlisted,
      "something reads `Coupon.rules` and this file does not say what it does with it. The column " +
        "is documented as a fallback that only applies without a published rulebook version; a new " +
        "reader either agrees with that or changes what the column means.",
    ).toEqual([]);
  });

  it("keeps no stale row — which is what makes a deletion fail here first", () => {
    const found = new Set(sweep());
    for (const [key, reason] of Object.entries(READERS)) {
      expect
        .soft(
          found.has(key),
          `${key} no longer reads \`Coupon.rules\`. If the column is being retired, this file is the ` +
            `first thing to update — and the schema comment, the coupons PATCH guard and ` +
            `docs/api-versioning.md are the rest of it.`,
        )
        .toBe(true);
      expect.soft(reason.length, `${key} needs a reason, not a placeholder`).toBeGreaterThan(40);
    }
  });
});
