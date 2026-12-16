import { describe, expect, it } from "vitest";
import { readSourceWithoutComments, sourceFiles } from "./org-scope-predicates.js";

/**
 * One switch, one answer (#899, §6.14).
 *
 * `config.ugc.displayActive: false` is the operator saying **do not show this
 * surface**, and three readers answered it three ways: `getPublicComments`
 * withheld everything, `buildContentPage` omitted its section, and
 * `getPublicReviews` withheld the list while continuing to publish the rating
 * summary — because it computed the aggregate one statement ABOVE the check.
 * Switching reviews off withdrew the opinions and kept publishing the stars.
 *
 * ## Why the repair is a callback and not a boolean
 *
 * The defect was not a missing check; reviews had one. It was a check in the
 * wrong place, and a `displayIsActive(config)` helper would have been called in
 * exactly that place. `ifDisplayed(config, withdrawn, read)` takes the read as a
 * function, so everything the surface would serve is inside something that is
 * not called — the order becomes structural rather than remembered.
 *
 * ## What this rule adds that the helper cannot
 *
 * A helper is only the one answer while everybody calls it. Nothing stops a
 * fourth surface writing `if (config.displayActive)` and getting the ordering
 * wrong in a new way — which is precisely the history: every one of the three
 * readers was written by somebody who knew about the switch.
 *
 * So the field itself is confined. Reading `displayActive` is allowed in the
 * gate, and in the three places that must name it because they DEFINE it — the
 * config's parse/serialise/defaults, the admin service that merges a PATCH, and
 * the route schema that declares it to a client. Everywhere else it is the
 * gate, and a new reader meets this test rather than a reviewer's memory.
 */

/** Where the field is legitimately named, each for a reason. */
const MAY_NAME_THE_FIELD: Record<string, string> = {
  "src/services/ugc/display-gate.ts": "the gate itself — the one reader of the switch",
  "src/models/content/content-relations.config.ts": "parses, serialises and defaults it",
  "src/services/ugc/ugc-config.service.ts": "merges an operator's PATCH and serves the DTO",
  "src/routes/content/content.routes.ts": "declares the field in the admin response schema",
};

/** How a public surface asks the question. */
const THE_GATE = /\bifDisplayed\s*\(/;

describe("the UGC display switch has one reader", () => {
  it("names `displayActive` only where it is defined, and asks through the gate elsewhere", () => {
    const offenders = sourceFiles()
      .filter((file) => !(file in MAY_NAME_THE_FIELD))
      .filter((file) => /\bdisplayActive\b/.test(readSourceWithoutComments(file)));

    expect(
      offenders,
      "read the switch through `ifDisplayed(config, withdrawn, read)` " +
        "(src/services/ugc/display-gate.ts) rather than branching on the field: " +
        "a surface that branches on it decides for itself what 'off' looks like, " +
        "and #899 is what that produced — an empty review list beside a live average",
    ).toEqual([]);
  });

  /*
   * 🔴 The positive control, because the allow-list IS the rule here.
   *
   * A registry whose allow-list has silently grown to cover everything refuses
   * nothing and passes for ever; and one whose predicate stopped matching does
   * the same. This asserts both ends: the gate is genuinely reached by every
   * public surface, and the permitted files really do still name the field.
   */
  it("the gate has all three public surfaces, and the allow-list is not stale", () => {
    const callers = [
      "src/services/ugc/ugc-read.service.ts",
      "src/services/content/content-page.service.ts",
    ];
    for (const file of callers) {
      expect
        .soft(THE_GATE.test(readSourceWithoutComments(file)), `${file} asks the gate`)
        .toBe(true);
    }
    // Two readers live in `ugc-read.service.ts` — comments and reviews — so the
    // file count is not the surface count, and the surface count is what matters.
    const reads = readSourceWithoutComments("src/services/ugc/ugc-read.service.ts");
    expect([...reads.matchAll(/\bifDisplayed\s*\(/g)], "both public reads ask").toHaveLength(2);

    for (const [file, why] of Object.entries(MAY_NAME_THE_FIELD)) {
      expect
        .soft(
          /\bdisplayActive\b/.test(readSourceWithoutComments(file)),
          `${file} is exempt because it ${why} — it no longer names the field, so drop the entry`,
        )
        .toBe(true);
    }
  });
});
