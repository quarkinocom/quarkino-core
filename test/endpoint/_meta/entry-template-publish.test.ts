import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { functionBlocks } from "./function-blocks.js";
import { withoutComments } from "./org-scope-predicates.js";

/**
 * A template can never become PUBLISHED (M52 T52.8 AC 2, AC 3).
 *
 * ## Why this polices the WRITES and not the reads
 *
 * AC 2 asks for a structural test that fails when a public read is added later
 * that does not exclude templates. Writing that as a rule over reads needs a
 * corpus of "public reads", and this codebase does not have one that can be
 * derived. Measured rather than assumed: **102 functions in `src/` read `Entry`
 * rows, and 73 of them do not restrict to `PUBLISHED`.** Narrowing to the ones
 * that do gives 24, of which 13 compose no public-visibility helper. Either
 * corpus ships as an exemption list of 13 or 73 — which is the hand-maintained
 * list AC 2 rejects, wearing a test's clothes, and it would put this milestone
 * in the position of adjudicating other milestones' reads.
 *
 * So the property is made true by construction instead of by enumeration.
 * `entries_template_never_published` refuses any row that is both a template and
 * `PUBLISHED`, and every public surface already filters on `PUBLISHED` — that is
 * what makes it a public surface. AC 1 then holds for public reads nobody has
 * written, for reads that compose no helper, and for raw SQL.
 *
 * **Where it does not reach, said plainly:** this does not fail when somebody
 * adds a public read that skips the status filter altogether. Such a read leaks
 * every DRAFT in the instance, which is a louder bug than a leaked template and
 * is not this milestone's to catch. `whereFor` carries the same exclusion for a
 * public viewer, so a read composing it is covered twice — a read composing
 * neither is outside both.
 *
 * This file holds the source half of the rule. The database half —
 * `pg_constraint` and a raw write the database refuses — is in
 * `test/integration/entry-templates.test.ts`, because it needs a database.
 */

const REPO_ROOT = join(import.meta.dirname, "../../..");

function sourceFiles(dir = join(REPO_ROOT, "src"), out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "generated") sourceFiles(p, out);
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
      out.push(relative(REPO_ROOT, p));
    }
  }
  return out;
}

/**
 * A WRITE of the published status — `status: "PUBLISHED"` inside a `data:`
 * payload rather than inside a `where`.
 *
 * Matched loosely and then filtered, because the two are the same eight
 * characters and telling them apart by regex alone is how a rule quietly stops
 * matching. Every occurrence is listed below with which one it is, so a new one
 * has to be classified rather than absorbed.
 */
const PUBLISHED_LITERAL = /status:\s*"PUBLISHED"/;

/**
 * The occurrences of `status: "PUBLISHED"` in the source, each classified.
 *
 * `write` means the value is being stored; `read` means it is narrowing a
 * query. The list is exact in both directions — a new occurrence fails this
 * file until somebody says which it is, which is the point: a second writer is
 * a second place the template refusal has to exist.
 */
const CLASSIFIED: Record<string, "write" | "read"> = {
  // The filter the canonical lookups spread, a `const` object of its own since #1320.
  "canonical.service.ts → PUBLISHED": "read",
  // #222: the forms list's own status, a filter's value.
  "list.schemas.ts → formListContract.PUBLISHED": "read",
  "form.repository.ts → findFormBySlug": "read",
  "form.repository.ts → findFormBySlugForOrg": "read",
  "entry.repository.ts → publishEntry": "write",
  "entry.repository.ts → findSisters": "read",
  "entry.repository.ts → findSisterInLocale": "read",
  "entry.repository.ts → findEntryByUrlEncode": "read",
  "entry.repository.ts → findEntryBySlug": "read",
  "entry.repository.ts → findPublishedGroupIdBySlug": "read",
  "entry.repository.ts → findPublishedGroupIdByUrlEncode": "read",
  "entry.repository.ts → findEntryForInherit": "read",
  "entry.repository.ts → findPublishedEntrySummaries": "read",
  "entry.repository.ts → listIndexableEntries": "read",
  "entry.repository.ts → findBreadcrumbNode": "read",
  "entry.repository.ts → findBreadcrumbNodes": "read",
  "entry.repository.ts → findDueUnpublish": "read",
  "entry.repository.ts → findPublishedEntryIds": "read",
  "entry-reference.repository.ts → listPublishedReferrers": "read",
  "dashboard-ops.repository.ts → contentByStatus": "read",
  "dashboard-ops.repository.ts → recentPublished": "read",
  "me-dashboard.service.ts → saveArticleForUser": "read",
  "content-read.service.ts → getPublishedSingleton": "read",
  "entry-hierarchy.service.ts → composedMovesFor": "read",
  "registry.ts → routableTypesWithoutContributor": "read",
  "taxonomy.repository.ts → publishedEntryPageForTerms": "read",
  "taxonomy.repository.ts → facetCounts": "read",
  "order-desk-lookup.service.ts → lookupPieces": "read",
  "contributors.ts → urls": "read",
  "content-read.service.ts → listPublishedEntries": "read",
  // M62b T62.7: the first-run tour's spine. `status: "PUBLISHED"` is a FILTER
  // passed to `listEntries` — the tour shows a step once its entry is published,
  // and nothing here writes a status.
  "onboarding.service.ts → listTourSpine": "read",
  // #1278: a public waitlist join by product id reads only a PUBLISHED product.
  // #1278: the join's one definition of a joinable product, read by both paths.
  "waitlist.ts → publishedProductWhere": "read",
  // A basket's suggestions draw only on PUBLISHED products of its own shop; a
  // template is never one (`entries_template_never_published`).
  "cart-suggestions.repository.ts → liveProductOf": "read",
};

/** The ONE function permitted to write the published status. */
const THE_PUBLISHER = "entry.repository.ts → publishEntry";

/** How that function declares it refuses a template. */
const REFUSES_TEMPLATES = /isTemplate[\s\S]*template_cannot_publish/;

describe("a template can never become PUBLISHED (M52 T52.8 AC 3)", () => {
  const FILES = sourceFiles();

  function occurrences(): { key: string; file: string; source: string }[] {
    const out: { key: string; file: string; source: string }[] = [];
    for (const file of FILES) {
      const source = readFileSync(join(REPO_ROOT, file), "utf8");
      if (!PUBLISHED_LITERAL.test(source)) continue;
      for (const block of functionBlocks(source)) {
        // Comments stripped FIRST. A block carries the doc comment of whatever
        // follows it, so a function beside a comment naming the status would
        // otherwise be pulled into the corpus for something it does not do —
        // and, the other way round, a claim in prose could satisfy the rule.
        const code = withoutComments(block.source);
        if (!PUBLISHED_LITERAL.test(code)) continue;
        const base = file.slice(file.lastIndexOf("/") + 1);
        out.push({ key: `${base} → ${block.name}`, file, source: code });
      }
    }
    return out;
  }

  it("scans the whole source tree, so the rule below is not vacuous", () => {
    expect(FILES.length).toBeGreaterThan(300);
    expect(occurrences().length).toBeGreaterThan(10);
  });

  it("every occurrence of the published status is classified as a read or a write", () => {
    const unknown = occurrences()
      .map((o) => o.key)
      .filter((key) => !(key in CLASSIFIED));
    expect(
      unknown,
      unknown.length === 0
        ? ""
        : `${unknown.length} new place(s) name the PUBLISHED status.\n  ` +
            unknown.join("\n  ") +
            "\nAdd each to CLASSIFIED in this file as 'read' or 'write'. A WRITE is a second " +
            "place a template could be published from, and it must refuse one the way " +
            "`publishEntry` does.",
    ).toEqual([]);
  });

  it("exactly one function writes it, and it is the one that refuses a template", () => {
    const writers = Object.entries(CLASSIFIED)
      .filter(([, kind]) => kind === "write")
      .map(([key]) => key);
    // Two writers is two places to remember, which is the shape this rule
    // exists to refuse: `content-schedule.service.ts` publishes from a worker
    // on a timer, so a guard on the admin endpoint would let a template go live
    // at 09:00 on a schedule somebody set before marking it.
    expect(writers).toEqual([THE_PUBLISHER]);

    const publisher = occurrences().find((o) => o.key === THE_PUBLISHER);
    expect(
      publisher,
      `${THE_PUBLISHER} no longer exists — the rule is measuring nothing`,
    ).toBeDefined();
    expect(
      REFUSES_TEMPLATES.test(publisher!.source),
      `${THE_PUBLISHER} writes the published status and does not refuse a template. ` +
        "The database refuses the row regardless (entries_template_never_published); this is " +
        "what turns a constraint violation into a sentence an editor can act on.",
    ).toBe(true);
  });

  it("every classification still names a real occurrence — a stale one is a hole", () => {
    const live = new Set(occurrences().map((o) => o.key));
    const stale = Object.keys(CLASSIFIED).filter((key) => !live.has(key));
    expect(
      stale,
      stale.length === 0
        ? ""
        : `${stale.length} classification(s) name nothing. A renamed or deleted function must ` +
            "re-open the question rather than carry its answer along:\n  " +
            stale.join("\n  "),
    ).toEqual([]);
  });
});
