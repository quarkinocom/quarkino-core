import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { withoutComments } from "./org-scope-predicates.js";

/**
 * "A customer may read only their own order" has ONE definition (#878).
 *
 * `loadMyOrder` in `order-read.service.ts` says so in its own comment, and for
 * years it was one copy of seven: cancel, withdraw, the invoice and its two
 * document reads, claims and claim evidence each wrote the condition inline.
 * M30 T30.21's sabotage found it — removing the owner check from the loader
 * turned exactly one scenario red, because every other endpoint was defended by
 * its own copy. A change to who may see an order had seven places to land and a
 * comment saying it had one; the claim service's copy had already drifted to
 * admit a `null` user as "any owner".
 *
 * Two structural facts make a second definition visible, and both are asserted:
 *
 *   - the customer-VISIBILITY predicate is called only by the loaders;
 *   - no other file compares an order's owner to a caller inline.
 *
 * Comments are stripped first — the loader's own comment names what it
 * replaced. `order.userId !== null` is a guest check, not an ownership rule,
 * and is not matched.
 */

const LOADER = "src/services/order/order-read.service.ts";
/**
 * An operator opening a claim asks whether the order was placed at all. It is
 * not who may see it: the order is theirs to read either way (D6 of #1470).
 */
const DESK_CLAIM = "src/services/order/claim/claim.service.ts";
const PREDICATE = "src/services/order/order-visibility.ts";

function sources(): { file: string; text: string }[] {
  return execFileSync("git", ["ls-files", "src/**/*.ts"], { encoding: "utf8" })
    .split("\n")
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !f.startsWith("src/generated/"))
    .map((file) => ({ file, text: withoutComments(readFileSync(file, "utf8")) }));
}

describe("the order ownership rule has one definition (#878)", () => {
  const files = sources();

  it("calls the customer-visibility predicate only from the loaders and the desk's claim", () => {
    const calls = files.flatMap(({ file, text }) =>
      [...text.matchAll(/(?<!function\s)\bisCustomerVisibleOrder\s*\(/g)].map(() => file),
    );
    // The corpus, so a renamed predicate cannot leave this green over nothing:
    // `loadMyOrder` and `loadGuestOrder`.
    expect(calls, "the predicate is called outside the loaders").toEqual([
      DESK_CLAIM,
      LOADER,
      LOADER,
    ]);
    expect(
      files.some(
        ({ file, text }) => file === PREDICATE && /function isCustomerVisibleOrder/.test(text),
      ),
      "the predicate moved — re-point this guard",
    ).toBe(true);
  });

  it("compares an order's owner to a caller nowhere but the loader", () => {
    const offenders = files.flatMap(({ file, text }) =>
      [...text.matchAll(/\border\.userId\s*!==(?!\s*null\b)/g)].map(() => file),
    );
    expect(
      offenders,
      "An inline ownership check on an order is a second definition of who may see it. " +
        "Take the order through `loadMyOrder` instead.",
    ).toEqual([LOADER]);
  });
});
