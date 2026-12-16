import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GATE } from "../../scripts/gate/definition.js";
import { exemptionFor, matchesIn } from "../../scripts/neutrality/lib.js";
import { DENYLIST, EXEMPTIONS, PRIVATE_SOURCE } from "../../scripts/neutrality/policy.js";

/**
 * The core carries no client brand (#121) — now one rule of `neutrality:check`.
 *
 * Quarkino Core is a white-label product. Before #121, a fresh instance still
 * spoke one specific client's identity: order numbers began with that client's
 * code, welcome emails greeted customers with its name, the entry a customer
 * scanned into their authenticator carried it, and the seeded demo catalogue
 * used a real fashion house's trademarks.
 *
 * #121 guarded that with its own scanner over `src` and `prisma`. M69 replaced
 * it with the neutrality gate step, which reads every tracked file — and it
 * found what this scanner could not: the brand URL-encoded in an `otpauth://`
 * example (`%20` was not a space to it), and the same trademarks throughout the
 * tests it never opened.
 *
 * What stays here is the promise #121 made, stated against the rule that now
 * keeps it: each shape it named is a term of `scripts/neutrality/policy.ts`,
 * and each spelling it caught is recorded there and must still match. No
 * pattern is spelled in this file, so the file is not an offender of its own.
 *
 * The instance's own name belongs in the `site_title` setting and reaches
 * templates as the ambient `{{siteName}}` variable; the order prefix belongs in
 * the `order_number_prefix` setting. See `src/services/settings/site-identity.ts`.
 */

describe("the core carries no client brand (#121)", () => {
  it("is enforced by the neutrality gate step over src and prisma, not by a second scanner", () => {
    expect(GATE.map((step) => step.id)).toContain("neutrality:check");
    for (const path of [
      "src/app.ts",
      "prisma/schema/kernel/identity.prisma",
      "src/modules/content/recipes/corporate-site.recipe.json",
    ]) {
      // A path that does not exist is trivially "not exempt": the check would
      // pass for a file the gate never reads (the schema was one file until M73).
      expect(existsSync(path), path).toBe(true);
      expect(exemptionFor(path, EXEMPTIONS), path).toBeUndefined();
    }
  });

  it.each([
    ["the client's brand name", "brand-name"],
    ["the client's domain and social handles", "brand-name"],
    ["the client's operating company", "operating-company"],
    ["the client's order and product code prefix", "brand-abbreviation"],
    ["a third-party trademark in demo data", "third-party-trademark"],
  ])("still forbids %s (term `%s`)", (_, id) => {
    const term = DENYLIST.find((each) => each.id === id);
    // The terms that name somebody live in a private file; without it only the public ones are checked.
    if (!term && PRIVATE_SOURCE === "none") return;
    expect(term, `no term ${id} in scripts/neutrality/policy.ts`).toBeDefined();
    expect(term!.history?.length, `${id} records no spelling it was written for`).toBeGreaterThan(
      0,
    );
    for (const spelling of term!.history!) {
      expect(
        matchesIn(spelling, [term!]),
        `${id} no longer catches a recorded spelling`,
      ).toHaveLength(1);
    }
  });
});
