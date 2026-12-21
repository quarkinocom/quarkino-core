import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { functionBlocks } from "./function-blocks.js";

/**
 * Every reorder writes a PERMUTATION, and every one of them says so here (#975).
 *
 * ## The sentence this file exists for
 *
 * > a partially renumbered page is a corrupted one, and it is corrupted silently
 *
 * #975 filed the shape and named **four** surfaces. The census it asked for
 * found **six**, over eight routes: `reorderDivisionsForAdmin` had the same
 * one-directional membership loop and no issue at all. That is the reason this
 * is a registry rather than four repairs — the defect was never "these four are
 * wrong", it was "nobody was counting".
 *
 * ## 🔴 And the exemplar three of the issues named was the weaker of two
 *
 * `entry-block.repository.ts::reorderBlocks` compared set sizes and membership;
 * `entry-layout.repository.ts::assertSameSet` also compared the request's LENGTH
 * to its set size. Against `{a,b,c}` the request `[a,a,b,c]` — the duplicate
 * shape #843 and #936 measured — passes the first and is refused by the second.
 * #881, #903 and #936 each told a reader to copy the first. There is one
 * implementation now, in `src/utils/ordering.ts`, and `reorderBlocks` is a
 * caller.
 *
 * ## What is pinned, and in which directions
 *
 * The SET of write functions that renumber a `sortOrder` from an array index,
 * keyed `<file>::<function>` and never on a line number. A new one that does not
 * reach the shared guard fails; a row whose function has gone fails. Both, because
 * a registry that only grows is a list rather than a rule.
 *
 * ## What this cannot see
 *
 * Whether a caller's guard is *correct* — only that it calls the one function
 * that is. The three conditions themselves are pinned by `ordering.test.ts` and
 * by an endpoint scenario on each of the six surfaces; the sabotage that proves
 * they are load-bearing is described there.
 */

const REPO = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();

/**
 * A write that assigns a position from an array index. Deliberately BROAD.
 *
 * 🔴 Two narrower matchers were tried and both were wrong in the direction that
 * matters. `sortOrder: index` alone caught eight writes that are not reorders —
 * `addRow` numbers the columns it is creating from a shape, an invoice numbers
 * its lines, a dashboard layout is deleted and rewritten whole. Requiring the
 * index to come from an `ordered*`/`*Ids` list dropped some of those and kept
 * `copyRowIntoLevel`, whose `ordered` is built locally and is total by
 * construction.
 *
 * So the matcher stays broad and every site it finds is CLASSIFIED below, in one
 * of two maps, with a reason. A new write lands in neither and fails — which is
 * the property wanted — and the ones that are not reorders are a recorded
 * judgement rather than a hole in a regex.
 */
const RENUMBERS = /sortOrder:\s*index\b/;
const GUARD = /\bassertPermutation\s*\(|\bassertSameSet\s*\(/;

/**
 * Writes that assign a position and have NOTHING to be a permutation of.
 *
 * Each numbers rows it is creating, or derives the order from something other
 * than a caller's id list. A guard here would have no set to check against.
 */
const NOT_A_REORDER: Record<string, string> = {
  "src/services/content/layout/reference-data.ts::presetRows":
    "numbers a layout preset's rows and columns from the code's own shape list (M71 T71.3). The " +
    "order is the preset's declaration; there is no prior set and no caller's ids.",
  "src/services/inventory/reference-data.ts::stockReasons.rows":
    "a stock reason's position is its place in the code's `STOCK_REASONS` registry (M71 T71.4), " +
    "as the seed wrote it; a default, so an operator's reorder is kept. No caller's list.",
  "src/repositories/content/entry-layout.repository.ts::addRow":
    "numbers the COLUMNS it is creating, from the row's shape — there is no prior set.",
  "src/repositories/content/entry-layout.repository.ts::reshapeRow":
    "renumbers a row's columns from a width list: the order comes from the SHAPE, not from ids.",
  "src/repositories/content/entry-layout.repository.ts::writeRow": "the same, on the write path.",
  "src/repositories/content/entry-layout.repository.ts::copyRowIntoLevel":
    "builds the order locally by splicing the new row into its siblings, so it is total by " +
    "construction. The caller supplies a POSITION, not a list.",
  "src/repositories/dashboard/dashboard-widget.repository.ts::replaceLayoutForAdmin":
    "deletes every widget and creates the new set — a replacement, not a reorder.",
  "src/services/content/reference.service.ts::referenceEdgesFrom":
    "numbers derived edges in the order they were found; nothing stored is renumbered.",
  "src/services/invoice/invoice.service.ts::createInvoiceDocument":
    "numbers the lines it is creating, in the order the caller holds them (an order's, or a renewal's one).",
  "src/services/invoice/credit-note.service.ts::issueCreditNote":
    "the same, for a credit note's lines.",
};

/**
 * The reorders: a caller sends an ordering of ids and rows are renumbered to it.
 *
 * 🔴 `reorderDivisions` is the row that was in no issue. It is listed first so a
 * reader meets the census before the four that were reported.
 */
const SITES: Record<string, string> = {
  "src/repositories/geo/division.repository.ts::reorderDivisions":
    "🔴 the sixth surface, named by no issue — found by deriving the population from the routes " +
    "rather than from #975's table of four.",
  "src/repositories/content/content-type.repository.ts::reorderFields":
    "content-type field attachment (#843). The only one of the six that checked nothing at all: a " +
    "field of ANOTHER type could not be written by the scoped updateMany and still consumed an index.",
  "src/repositories/taxonomy/taxonomy.repository.ts::reorderTerms":
    "taxonomy terms (#881). Takes its parent now, because siblings are per parent and the guard " +
    "must read the same set the write touches.",
  "src/repositories/spec/spec.repository.ts::reorderGroups": "a spec form's groups (#903).",
  "src/repositories/spec/spec.repository.ts::reorderKeys": "a spec group's keys (#903).",
  "src/repositories/menu/menu.repository.ts::reorderItems":
    "menu items (#936). Takes its parent, as the taxonomy one does.",
  "src/repositories/content/entry-block.repository.ts::reorderBlocks":
    "entry blocks — a CALLER, not the model. It held the two-condition copy three issues told " +
    "readers to imitate, and its read of the existing set moved inside the transaction with it.",
  "src/repositories/content/entry-layout.repository.ts::reorderRows":
    "an entry layout's rows — the original three-condition guard, through the `assertSameSet` " +
    "wrapper that keeps its `where` prefix.",
  "src/repositories/content/entry-layout.repository.ts::arrangeBlocks":
    "blocks into columns: BOTH a reorder within a column and a move between them, so it asserts " +
    "twice — once over the columns and once over the blocks they hold.",
};

interface Site {
  key: string;
  guarded: boolean;
}

function census(): Site[] {
  const files = execFileSync("git", ["ls-files", "src/**/*.ts"], { encoding: "utf8" })
    .split("\n")
    .filter((f) => f.endsWith(".ts") && !f.startsWith("src/generated/"));

  const found: Site[] = [];
  for (const file of files) {
    const source = readFileSync(`${REPO}/${file}`, "utf8");
    if (!RENUMBERS.test(source)) continue;
    for (const block of functionBlocks(source)) {
      if (!RENUMBERS.test(block.source)) continue;
      found.push({ key: `${file}::${block.name}`, guarded: GUARD.test(block.source) });
    }
  }
  return found;
}

describe("every reorder asserts a permutation (#975)", () => {
  const sites = census();

  it("finds the reorder writes at all — the matcher itself must not rot", () => {
    // Nine reorders over six operations (spec has two, the layout file two),
    // plus eight writes that only look like one. The first number is the
    // finding: #975 reported four.
    expect(Object.keys(SITES).length).toBe(9);
    // Nine functions in SEVEN files over SIX operations: the spec repository
    // holds two (groups and keys) and the layout repository holds two (rows and
    // the arrangement), and spec's pair is one operation on two levels.
    const reorderFiles = new Set(Object.keys(SITES).map((k) => k.split("::")[0]));
    expect(reorderFiles.size).toBe(7);
    expect(sites.length).toBeGreaterThanOrEqual(17);
  });

  it("no REORDER renumbers from an index without reaching the shared guard", () => {
    const unguarded = sites.filter((s) => s.key in SITES && !s.guarded).map((s) => s.key);
    expect(
      unguarded,
      unguarded.length === 0
        ? ""
        : "These renumber rows from an array index and never call `assertPermutation`. A reorder " +
            "that accepts a subset does not fail — it renumbers what it was given and leaves the " +
            "rest where they were, and the next read looks fine:\n  " +
            unguarded.join("\n  "),
    ).toEqual([]);
  });

  it("every write that assigns a position is classified, one way or the other", () => {
    const missing = sites
      .filter((s) => !(s.key in SITES) && !(s.key in NOT_A_REORDER))
      .map((s) => s.key);
    expect(
      missing,
      missing.length === 0
        ? ""
        : "These assign a position from an array index and are in neither map. Put each in " +
            "SITES (it reorders a caller's id list, and must call `assertPermutation`) or in " +
            "NOT_A_REORDER with the reason it has no prior set — the sixth reorder surface was " +
            `found this way and not by a report:\n  ${missing.join("\n  ")}`,
    ).toEqual([]);
  });

  it("every row in either map is still a real site — a stale one is a blind spot", () => {
    const keys = new Set(sites.map((s) => s.key));
    const stale = [...Object.keys(SITES), ...Object.keys(NOT_A_REORDER)].filter(
      (key) => !keys.has(key),
    );
    expect(
      stale,
      stale.length === 0 ? "" : `These rows name no write any more:\n  ${stale.join("\n  ")}`,
    ).toEqual([]);
  });

  it("there is ONE implementation of the three conditions", () => {
    const files = execFileSync("git", ["ls-files", "src/**/*.ts"], { encoding: "utf8" })
      .split("\n")
      .filter((f) => f.endsWith(".ts") && !f.startsWith("src/generated/"));
    // The condition that separates the two versions that used to exist.
    const pattern = /\.size\s*===\s*\w+\.length/;
    const holders = files.filter((f) => f && pattern.test(readFileSync(`${REPO}/${f}`, "utf8")));
    expect(
      holders,
      "the duplicate condition must live in exactly one place — two copies is how the weaker " +
        "version of this guard came to exist and be recommended",
    ).toEqual(["src/utils/ordering.ts"]);
  });
});
