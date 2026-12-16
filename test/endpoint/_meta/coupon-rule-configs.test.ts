import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { expectRegistry } from "../../helpers/registry-expect.js";

const { listRuleTypes, getRule } = await import("../../../src/services/coupon/registry.js");

/**
 * Every coupon rule declares what its config may contain, and the declaration
 * agrees with what the code reads (#828).
 *
 * ## The sentence this file exists for
 *
 * > a mistyped gate does not fail — it silently removes the restriction
 *
 * `USAGE_LIMIT {"maxTotal": "5"}` is what an HTML form produces without
 * coercion, and it was an **unlimited** coupon: the reader returns `null` for a
 * wrong-typed value and every gate treats `null` as *not configured*. Seven of
 * the twenty registered types declared no `validate` at all.
 *
 * 🔴 **"Every type declares a `validate`" would go green over the issue's own
 * opening example.** `USAGE_LIMIT` had one — it checked `scope`, the single key
 * that cannot make the rule unlimited, and said nothing about `maxTotal` or
 * `maxPerCustomer`. So what is asserted here is not that a check EXISTS but
 * that the declaration and the readers name the same keys, in both directions:
 *
 * 1. Every key any rule reader reads is declared by some rule. A key nobody
 *    declares can never arrive — the registry refuses the write — so a reader
 *    of it is reading something that is always absent.
 * 2. Every declared key is read by something. An accepted key nothing reads is
 *    a configuration an operator can write and watch do nothing, which is the
 *    same class of defect seen from the other end.
 *
 * ## What this cannot see
 *
 * It does not attribute a key to its own rule type: `USAGE_LIMIT`'s two caps are
 * read in `caps.ts`, under a lock, because the CLAIM takes the same decision
 * (#829) — so a per-type textual sweep would have found nothing there and
 * declared the type clean. The set comparison is over the whole `rules/`
 * directory for that reason, and it is the weaker claim honestly made rather
 * than the stronger one made falsely.
 */

const RULES_DIR = "src/services/coupon/rules";

/** Keys read out of a rule config anywhere in the rules directory. */
function keysRead(): Set<string> {
  const files = execFileSync("git", ["ls-files", `${RULES_DIR}/*.ts`], { encoding: "utf8" })
    .split("\n")
    .filter((path) => path.endsWith(".ts") && !path.endsWith(".test.ts"));
  const keys = new Set<string>();
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    // `read*(config, "x")` and `read*(c, "x")` — the config parameter's two
    // spellings. A read on any other receiver is a row inside a key (a TIERED
    // tier), not a key of the config itself.
    for (const match of source.matchAll(/read\w+\((?:config|c), "(\w+)"/g)) keys.add(match[1]!);
    // The two direct property reads: `c.scope`, `config.tiers`.
    for (const match of source.matchAll(/\b(?:config|c)\.(\w+) /g)) keys.add(match[1]!);
  }
  return keys;
}

/** Keys declared across every registered rule's `config`. */
function keysDeclared(): Set<string> {
  const keys = new Set<string>();
  for (const type of listRuleTypes()) {
    for (const key of Object.keys(getRule(type)!.config)) keys.add(key);
  }
  return keys;
}

/**
 * Keys a reader touches that no rule may carry, with the reason.
 *
 * Empty, and it is meant to stay that way: a row here is a reader of something
 * the write path refuses, which is dead code wearing the costume of a feature.
 */
const NOT_CONFIG_KEYS: Record<string, string> = {};

describe("every coupon rule declares the config it reads", () => {
  it("registers every type with a declaration, and holds the census by its members", () => {
    const types = listRuleTypes();
    /*
     * 🔴 TWENTY-TWO, not the twenty the issue counted — `FIRST_ORDER` and
     * `NEW_CUSTOMER` share one handler object and are easy to count once, and
     * `AUDIENCE` post-dates the census. Ten of them declared no `validate` at
     * all rather than the seven reported.
     *
     * The census was pinned as a count, because the issue's claim was one. It
     * is held by its members now (M72 T72.8): the kernel has no rule types,
     * and every rule commerce's manifest contributes is here, by key. A
     * twenty-third is a manifest entry, reached by the loop below; a type
     * registered outside a manifest is named.
     */
    expectRegistry(types, { slot: "couponRules", kernel: [] });
    for (const type of types) {
      const handler = getRule(type)!;
      expect.soft(handler.config, `${type} declares no config`).toBeTruthy();
      expect.soft(typeof handler.config, `${type}'s config is not an object`).toBe("object");
    }
  });

  it("declares every key a reader reads", () => {
    const declared = keysDeclared();
    const undeclaredReads = [...keysRead()].filter(
      (key) => !declared.has(key) && !(key in NOT_CONFIG_KEYS),
    );
    expect(
      undeclaredReads.sort(),
      "a rule reads a config key no rule declares. The write path refuses any key that is not " +
        "declared, so this read can only ever see `undefined` — either declare the key or drop " +
        "the read.",
    ).toEqual([]);
  });

  it("reads every key it declares", () => {
    const read = keysRead();
    const unreadDeclarations = [...keysDeclared()].filter((key) => !read.has(key));
    expect(
      unreadDeclarations.sort(),
      "a rule accepts a config key nothing reads — an operator can write it, watch it validate, " +
        "and watch it do nothing.",
    ).toEqual([]);
  });

  it("finds keys at all, on both sides", () => {
    // The guard on the guard. Two regexes and a registry walk; any of them
    // returning nothing would make both directions above vacuously true.
    expect(keysRead().size).toBeGreaterThan(10);
    expect(keysDeclared().size).toBeGreaterThan(10);
  });
});
