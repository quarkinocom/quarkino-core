import { describe, expect, it } from "vitest";

/**
 * Two `where` fragments are composed under `AND`, never by spread (#694).
 *
 * ## The defect
 *
 * `{ ...(p.filter ?? {}), ...toUsersWhere(p) }` is not a conjunction. It is a
 * merge, and a key written by both sides survives only once — the later one.
 * Which side that is depends on the order of two lines in a repository that
 * knows nothing about the feature on the other side.
 *
 * The admin user list is the surface, so the constraint that vanishes is an
 * access rule: `deletedAt: null` is what keeps tombstones out of a grid, and a
 * filter that happened to write the same key would silence it — or be silenced
 * by it, equally silently, which is the version this site actually had. #560
 * settled the same question inside `list-query.ts` and this is the other half.
 *
 * ## Why a derived rule rather than a fix
 *
 * The issue named eight call sites, found by hand. A guard that reproduced
 * those eight would have measured the search rather than the codebase, so both
 * the corpus and the verdict here are computed:
 *
 *  - **The corpus** is every place a fragment a list contract can produce is
 *    spread into a predicate — a `where` destructured from `<x>Contract.resolve`,
 *    or a parameter typed `Prisma.<Model>WhereInput` and named for a filter.
 *  - **The verdict** comes from what a contract can actually emit. `list-query.ts`
 *    writes exactly three kinds of key: the tiebreaker (`id`), `AND` for an
 *    ownership clause, and the model's declared `dateRanges` columns. The set is
 *    read out of the source on every run rather than typed here.
 *
 * A site is unsafe when the predicate ALSO writes one of those keys, or when it
 * spreads a second fragment whose keys are invisible at the site. Everything
 * else is safe by key-disjointness, and that verdict is recomputed rather than
 * declared — so a repository that adds a `createdAt` filter tomorrow becomes
 * unsafe without anybody remembering this rule exists.
 *
 * ## The ninth site, and what it says about the derivation
 *
 * `listClaimQueue` had the same defect in the opposite shape: it spread the
 * contract's `where` and then wrote a top-level `AND:` of its own, so a
 * contract that set `where.AND` for an ownership filter lost it — silently, and
 * only for the caller who also asked for the age filter. It was found by hand
 * during T7A.2, not by this rule. **The rule names it**: `AND` is a key a
 * contract emits, so a predicate that spreads a contract fragment and writes
 * `AND` beside it is unsafe by construction. That is the answer to the question
 * the breakdown asked, and it is the reason the verdict is computed from what
 * `list-query.ts` emits rather than from the list of sites somebody found.
 */

import {
  contractEmittableKeys,
  spreadSites,
  verdictFor,
  type Site,
} from "../helpers/where-composition-scan.js";

/**
 * Sites that spread a contract fragment and are allowed to, with the reason.
 *
 * 🔒 An entry is a DECISION. "It is fine in practice" is not one — the whole
 * defect is that the collision depends on what the OTHER side writes, which is
 * not visible here. The map is a ratchet: an entry naming a site the rule no
 * longer flags fails, so an exemption cannot outlive the composition it excuses.
 */
const ALLOWED_SPREAD: Record<string, string> = {};

describe("two `where` fragments are composed under AND (#694)", () => {
  const EMITTABLE = contractEmittableKeys();
  const SITES = spreadSites();

  const verdictOf = (site: Site) => verdictFor(site, EMITTABLE);

  it("🔒 the scan found the contract's emittable keys and the sites", () => {
    // Without these the rule below passes over nothing — the shape of a
    // fail-closed guard reporting success on an empty world.
    expect(EMITTABLE.has("id"), "`list-query.ts` no longer names a tiebreaker").toBe(true);
    expect(EMITTABLE.has("AND"), "`list-query.ts` no longer ANDs its ownership clause").toBe(true);
    expect(EMITTABLE.size, "no date-range column found in any contract").toBeGreaterThan(3);
    expect(
      SITES.length,
      "no contract fragment is spread anywhere — the scan is broken",
    ).toBeGreaterThan(10);
  });

  it("🔒 no fragment is spread where its keys could collide unseen", () => {
    const unsafe = SITES.filter(
      (site) => ALLOWED_SPREAD[site.key] === undefined && verdictOf(site).length > 0,
    ).map((site) => `${site.file}:${site.line} ${verdictOf(site).join("; ")}`);
    expect(
      unsafe,
      "a spread is not a conjunction: a key written by both sides survives once, and which one " +
        "depends on the order of two lines. Compose these under `AND: [a, b]`, or add the site to " +
        "ALLOWED_SPREAD with the reason:\n  " +
        unsafe.join("\n  "),
    ).toEqual([]);
  });

  it("🔒 no exemption outlives the composition it excuses", () => {
    const flagged = new Set(
      SITES.filter((site) => verdictOf(site).length > 0).map((site) => site.key),
    );
    const stale = Object.keys(ALLOWED_SPREAD).filter((key) => !flagged.has(key));
    expect(stale, "exempted and no longer flagged — delete the exemption").toEqual([]);
  });

  it("🔒 every exemption gives a reason", () => {
    for (const [site, reason] of Object.entries(ALLOWED_SPREAD)) {
      expect(reason.length, `${site} needs a written reason`).toBeGreaterThan(30);
    }
  });
});
