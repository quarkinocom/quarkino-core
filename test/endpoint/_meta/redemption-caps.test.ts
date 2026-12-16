import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { COUNTING_RULE_TYPES } from "../../../src/services/coupon/rules/caps.js";

/**
 * A redemption cap is decided TWICE, so it must be written ONCE (wave 3, W3.10).
 *
 * `USAGE_LIMIT` and `ONE_PER_CUSTOMER` are evaluated at the cart, against
 * counts taken while the customer is looking at it, and again by
 * `claimCouponRedemption` under the rulebook's row lock, against counts taken
 * from the ledger microseconds before the row is written. #829 is what happened
 * when only the first of those existed.
 *
 * ## What can go wrong now that could not go wrong before
 *
 * A **fifth** counting rule. Somebody adds `TWO_PER_HOUSEHOLD`, reads
 * `ctx.couponCustomerRedemptions` in its `evaluate`, and every test passes:
 * the cart enforces it, the storefront shows the right refusal, and the CLAIM
 * does not know the rule exists — so the cap holds right up until two people
 * press pay at the same moment. That is #829 again, for one rule, and invisible
 * because the rule itself is correct.
 *
 * The population is therefore derived from the SOURCE, not from a list somebody
 * maintains: every `couponRule` block whose body TOUCHES a count — either by
 * naming one of the four context fields directly, or by taking the whole set
 * through `countsOf(ctx)`.
 *
 * 🔴 The first version of this scan looked for the four field names alone, and
 * it failed on the commit that wrote it: the refactor it was written to protect
 * had just moved those names out of `gates.ts` into `caps.ts`, so both rules
 * read a count through `countsOf(ctx)` and matched nothing. Green would have
 * meant "no rule reads a count", which is the vacuous answer this file exists
 * to refuse — and it is only the non-vacuity clause that turned a silent pass
 * into a failure. **A scan for the OLD spelling of a thing you have just
 * renamed matches nothing and reports success.**
 *
 * ## 🔴 Why the check is a text scan and not a behavioural one
 *
 * There is no way to ask a registered rule "which context fields do you read".
 * `evaluate` is an opaque function; a probe that fed it a context with one
 * field poisoned would answer for the branch it happened to take, not for the
 * rule. Reading the source is the honest instrument here, and the non-vacuity
 * clause below is what keeps it from quietly matching nothing.
 */

const RULES_DIR = "src/services/coupon/rules";
const CAPS = `${RULES_DIR}/caps.ts`;

/** The four context fields a redemption cap is decided from. */
const COUNT_FIELDS = [
  "couponGlobalRedemptions",
  "couponCustomerRedemptions",
  "rulebookRedemptions",
  "rulebookCustomerRedemptions",
] as const;

/**
 * Both ways a rule body can reach a count: name a field, or take them all.
 *
 * `countsOf(` is in here because it is the CURRENT spelling — the one the
 * refactor introduced — and the field names stay because the naive way to add a
 * fifth counting rule is still to reach into the context directly.
 */
const TOUCHES_A_COUNT = [...COUNT_FIELDS, "countsOf("] as const;

const gates = readFileSync(`${RULES_DIR}/gates.ts`, "utf8");

/**
 * Every `couponRule({ type: "X", … })` block, paired with its own body.
 *
 * Split on the `couponRule(` token rather than by brace balance: each block
 * runs to the next `couponRule(` or to the end of the file, which is exactly
 * the window a rule's body occupies here. The `type:` of the NEXT block cannot
 * leak in, because the split consumes the token that starts it.
 */
function registeredBlocks(source: string): { type: string; body: string }[] {
  return source
    .split("couponRule(")
    .slice(1)
    .map((chunk) => ({ type: /type:\s*"([A-Z_]+)"/.exec(chunk)?.[1] ?? "", body: chunk }))
    .filter((block) => block.type !== "");
}

describe("redemption caps are decided in one place (#829)", () => {
  it("every rule that reads a redemption count is declared as a counting rule", () => {
    const reading = registeredBlocks(gates)
      .filter((block) => TOUCHES_A_COUNT.some((token) => block.body.includes(token)))
      .map((block) => block.type)
      .sort();
    expect(
      reading,
      "a rule whose verdict depends on a redemption count and is not in " +
        "`COUNTING_RULE_TYPES` is enforced at the cart and NOT at the claim — " +
        "which is #829 again, for that rule, and silently",
    ).toEqual([...COUNTING_RULE_TYPES].sort());
  });

  it("the gates read those counts only through the shared cap module", () => {
    // The delegation is the mechanism: a gate that inlines the comparison again
    // is a second implementation of a decision taken in two places, and the day
    // they disagree the cart quotes a discount the checkout refuses.
    for (const type of COUNTING_RULE_TYPES) {
      const block = registeredBlocks(gates).find((b) => b.type === type);
      expect.soft(block, `${type} is no longer registered in gates.ts`).toBeDefined();
      if (!block) continue;
      expect
        .soft(
          /(usageLimitVerdict|onePerCustomerVerdict)\(/.test(block.body),
          `${type} must reach its verdict through caps.ts, not inline the comparison`,
        )
        .toBe(true);
    }
  });

  it("the claim reaches the same verdict function", () => {
    const claim = readFileSync("src/services/coupon/redemption.service.ts", "utf8");
    expect(claim).toContain("redemptionCapVerdict");
    // And it takes the lock the whole decision depends on. Named here because
    // the verdict alone is worthless if it is decided against counts nobody
    // serialised — which is precisely what #829 was.
    expect(claim).toMatch(/SELECT "id" FROM "coupon_rulebooks"[\s\S]*FOR UPDATE/);
  });

  it("the cap arithmetic lives in a module with no rule registrations", () => {
    // `caps.ts` is imported from inside a transaction. If it ever pulled the
    // registry in, claiming a redemption would load every rule and everything
    // each one imports — and the reason a claim can import it at all is that it
    // does not. Since M72 T72.4 a rule is defined with `couponRule(`, so that is
    // the spelling it must not contain.
    const caps = readFileSync(CAPS, "utf8");
    expect(caps).not.toContain("couponRule(");
    expect(caps).not.toContain("../registry.js");
  });

  it("is not vacuous: the scan sees the rules it is about", () => {
    // The clause above passes trivially if `registeredBlocks` returns nothing,
    // or if the count fields were renamed out from under it. Both are floors on
    // the instrument rather than on the code.
    const blocks = registeredBlocks(gates);
    expect(blocks.length, "the splitter found no registered rules at all").toBeGreaterThan(8);
    expect(
      blocks.filter((b) => TOUCHES_A_COUNT.some((t) => b.body.includes(t))).length,
      "no rule touches a count at all — the spellings have moved and this file is asleep",
    ).toBe(COUNTING_RULE_TYPES.length);
    // And the field names themselves still exist where the arithmetic reads
    // them. Renaming a field would otherwise leave `countsOf(` matching while
    // the direct-access half of the scan quietly stopped meaning anything.
    const caps = readFileSync(CAPS, "utf8");
    for (const field of COUNT_FIELDS) {
      expect.soft(caps, `${field} is no longer read in caps.ts`).toContain(field);
    }
  });
});
