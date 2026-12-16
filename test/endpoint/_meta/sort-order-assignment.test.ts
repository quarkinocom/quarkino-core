import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { functionBlocks } from "./function-blocks.js";

/**
 * Every row of an ordered table is created with a position, and every create
 * that assigns one says so here (#881, #903, #936).
 *
 * ## The sentence this file exists for
 *
 * > a total reorder over a set that starts degenerate still produces an order
 * > nobody authored, the first time anybody drags anything
 *
 * `reorder-sites.test.ts` pins the other half: that a reorder is a permutation.
 * The two are one property split across two moments. A perfect reorder over
 * three rows that all sit at `0` renumbers them in whatever order the tiebreak
 * happened to show the operator, which is not the order they asked for and not
 * one anybody can see was wrong.
 *
 * ## The census found THREE different wrong versions of one line
 *
 * | surface        | what it wrote                                  | what that means               |
 * | -------------- | ---------------------------------------------- | ----------------------------- |
 * | taxonomy terms | nothing — the column default `0`               | every sibling ties            |
 * | menu items     | nothing unless the caller sent one             | the tie is the STARTING state |
 * | geo divisions  | nothing unless the caller sent one             | the same                      |
 * | spec groups    | `count({ where: { formId } })`                 | collides after any delete     |
 * | spec keys      | `count({ where: { groupId } })`                | the same                      |
 * | type fields    | `body.sortOrder ?? type.fields.length`         | both, plus a supplied index   |
 * | entry blocks   | `findFirst … desc` — correct, and unlocked     | two parallel adds tie         |
 * | entry rows     | the same                                       | the same                      |
 *
 * 🔴 `count()` is the number of siblings and the position wanted is one past the
 * highest. They agree on every input **until something is deleted**, which is
 * why a create-only test cannot tell them apart, and why the scenario that does
 * is a delete in the middle.
 *
 * ## What is pinned, and in which directions
 *
 * 1. The MODELS in the family are derived from the code, not listed by hand:
 *    a model is in it when some function renumbers it from an array index.
 *    A seventh reorder surface therefore drags its create in here too.
 * 2. Every create of one of those models either reaches `nextSortOrder` or is
 *    classified, with the reason its position needs no append.
 * 3. Both directions: a row naming a function that no longer exists fails, so
 *    the file cannot quietly become a list of things that used to be true.
 *
 * ## What this cannot see
 *
 * Whether the SCOPE is right. `nextSortOrder(tx, tx.term, { taxonomyId })`
 * without `parentId` compiles, appends after the deepest sibling anywhere in the
 * vocabulary, and produces gaps rather than ties — which no ordering assertion
 * notices. The scope is stated in each surface's scenario document, where a
 * reader can check it, and the helper's own tests pin that the lock is keyed on
 * the same object the aggregate filters by.
 */

const REPO = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();

/** The same matcher `reorder-sites.test.ts` uses, on purpose: one family, one definition. */
const RENUMBERS = /sortOrder:\s*index\b/;
const HELPER = /\bnextSortOrder\s*\(/;

/**
 * Models whose rows are renumbered by something, and are therefore ordered —
 * with what a create of one owes.
 *
 * `append`: rows arrive one at a time, so a create must take the next position.
 * `whole-set`: rows are only ever created as a complete set, numbered from their
 * own enumeration, so their order is total by construction and an append would
 * have nothing to append after.
 */
const ORDERED_MODELS: Record<string, "append" | "whole-set"> = {
  contentTypeField: "append",
  term: "append",
  specGroup: "append",
  specKey: "append",
  menuItem: "append",
  division: "append",
  entryBlock: "append",
  entryRow: "append",
  entryColumn: "whole-set",
  // A dashboard layout is deleted and written again whole; there is no create
  // of a single widget into an existing set.
  dashboardWidget: "whole-set",
  // Reached because an invoice and a credit note create their LINES nested
  // inside the document, numbered from the order the document holds them.
  legalDocument: "whole-set",
};

/**
 * Creates that assign a position without appending, each with the reason there
 * is nothing to append after.
 */
const NO_APPEND_NEEDED: Record<string, string> = {
  "src/repositories/content/entry-block.repository.ts::createFullWidthRow":
    "takes the BLOCK's position: a block placed without a column gets a row of its own, and the " +
    "two are one position in two scopes. Appending again would put the row past its block.",
  "src/repositories/content/entry-copy.repository.ts::copyEntryLayout":
    "copies a layout whole — every position comes from the source tree, which was already an " +
    "order somebody authored.",
  "src/repositories/content/entry-layout.repository.ts::writeRow":
    "the copy path: the row's position is its index in the spec being copied, and the blocks " +
    "continue the destination entry's own sequence from its maximum, inside the caller's " +
    "transaction.",
};

/**
 * Creates that SHOULD append and do not yet, each with the issue that owns it.
 *
 * A known gap and an unclassified one look identical in a green suite, which is
 * the whole reason this map exists rather than an exemption in a regex. It must
 * stay small, and every row must name an issue.
 */
const PENDING: Record<string, string> = {
  "src/repositories/content/content-type.repository.ts::attachField":
    "#1088 — writes `body.sortOrder ?? type.fields.length`, so an explicit index is persisted " +
    "verbatim and the default collides after a detach. Found while closing #843, which three " +
    "documents were using as the placeholder for this rule; it needs a decision about whether an " +
    "explicit `sortOrder` belongs in the create body at all, so it is not folded in here.",
};

interface Site {
  key: string;
  models: string[];
  appends: boolean;
}

function sourceFiles(): string[] {
  return execFileSync("git", ["ls-files", "src/**/*.ts"], { encoding: "utf8" })
    .split("\n")
    .filter((f) => f.endsWith(".ts") && !f.startsWith("src/generated/"));
}

/** The models some function renumbers from an array index — the family, derived. */
function renumberedModels(): Set<string> {
  const found = new Set<string>();
  for (const file of sourceFiles()) {
    const source = readFileSync(`${REPO}/${file}`, "utf8");
    if (!RENUMBERS.test(source)) continue;
    for (const block of functionBlocks(source)) {
      if (!RENUMBERS.test(block.source)) continue;
      for (const match of block.source.matchAll(
        /\.(\w+)\.(?:updateMany|update|create|createMany)\(/g,
      )) {
        found.add(match[1]!);
      }
    }
  }
  return found;
}

/** Every function that creates a row of an `append` model. */
function createSites(): Site[] {
  const appendModels = Object.keys(ORDERED_MODELS).filter((m) => ORDERED_MODELS[m] === "append");
  const creates = new RegExp(`\\.(${appendModels.join("|")})\\.create(?:Many)?\\(`, "g");
  const sites: Site[] = [];
  for (const file of sourceFiles()) {
    const source = readFileSync(`${REPO}/${file}`, "utf8");
    if (!new RegExp(creates.source).test(source)) continue;
    for (const block of functionBlocks(source)) {
      const models = [...new Set([...block.source.matchAll(creates)].map((m) => m[1]!))];
      if (models.length === 0) continue;
      sites.push({ key: `${file}::${block.name}`, models, appends: HELPER.test(block.source) });
    }
  }
  return sites;
}

describe("every create of an ordered row assigns a position (#881 · #903 · #936)", () => {
  const sites = createSites();

  it("the family is derived from the reorders, and every member is classified", () => {
    const derived = renumberedModels();
    const unclassified = [...derived].filter((m) => !(m in ORDERED_MODELS));
    expect(
      unclassified,
      unclassified.length === 0
        ? ""
        : "Something renumbers these models from an array index, so a create of one has an order " +
            "to join. Classify each: `append` (a row arrives alone and must take the next " +
            "position) or `whole-set` (rows are only ever created as a complete, self-numbered " +
            `set):\n  ${unclassified.join("\n  ")}`,
    ).toEqual([]);

    const stale = Object.keys(ORDERED_MODELS).filter((m) => !derived.has(m));
    expect(
      stale,
      stale.length === 0
        ? ""
        : `Nothing renumbers these any more, so the row is a claim nobody checks:\n  ${stale.join("\n  ")}`,
    ).toEqual([]);
  });

  it("finds the creates at all — the matcher itself must not rot", () => {
    // Eight `append` models across eleven create sites. The numbers are here so
    // a matcher that silently stops matching fails loudly rather than passing
    // vacuously, which is the way a registry usually dies.
    //
    // `reshapeRow` is NOT one of the eleven, and that is the classification
    // working: it creates only `entryColumn`s, which are `whole-set` — a row's
    // columns come from its shape, all of them, every time.
    expect(Object.values(ORDERED_MODELS).filter((k) => k === "append").length).toBe(8);
    expect(sites.length).toBeGreaterThanOrEqual(11);
  });

  it("no create of an ordered row takes the column default", () => {
    const missing = sites
      .filter((s) => !s.appends && !(s.key in NO_APPEND_NEEDED) && !(s.key in PENDING))
      .map((s) => s.key);
    expect(
      missing,
      missing.length === 0
        ? ""
        : "These create a row of an ordered table without calling `nextSortOrder`. Either call " +
            "it — the scope is the WHOLE sibling key, parent included — or add a row to " +
            "NO_APPEND_NEEDED saying why the position is total by construction. Three different " +
            "wrong versions of this line were already in the tree, and two of them looked " +
            `right:\n  ${missing.join("\n  ")}`,
    ).toEqual([]);
  });

  it("nothing claims an exemption it no longer needs", () => {
    const appending = new Set(sites.filter((s) => s.appends).map((s) => s.key));
    const contradicted = [...Object.keys(NO_APPEND_NEEDED), ...Object.keys(PENDING)].filter((key) =>
      appending.has(key),
    );
    expect(
      contradicted,
      contradicted.length === 0
        ? ""
        : `These call the helper AND claim they do not need to — delete the row:\n  ${contradicted.join("\n  ")}`,
    ).toEqual([]);
  });

  it("every classified row is still a real create site", () => {
    const keys = new Set(sites.map((s) => s.key));
    const stale = [...Object.keys(NO_APPEND_NEEDED), ...Object.keys(PENDING)].filter(
      (key) => !keys.has(key),
    );
    expect(
      stale,
      stale.length === 0 ? "" : `These rows name no create any more:\n  ${stale.join("\n  ")}`,
    ).toEqual([]);
  });

  it("every PENDING row names the issue that owns it", () => {
    // The difference between a known gap and an unclassified one is that
    // somebody can find out what is being done about it.
    for (const [key, reason] of Object.entries(PENDING)) {
      expect.soft(reason, `${key} must name an issue`).toMatch(/#\d+/);
    }
    // And the map stays small on purpose: a registry whose exception list grows
    // is a rule being negotiated away one row at a time.
    expect(Object.keys(PENDING).length).toBeLessThanOrEqual(2);
  });

  it("there is ONE implementation of the append", () => {
    const owners = sourceFiles()
      .filter((file) => !file.endsWith(".test.ts"))
      .filter((file) =>
        /_max:\s*\{\s*sortOrder:\s*true\s*\}/.test(readFileSync(`${REPO}/${file}`, "utf8")),
      );
    // A second one would be a second place for `count()` to come back. The
    // helper is also where the advisory lock lives, so a hand-rolled copy is not
    // merely a duplicate — it is a duplicate without the lock, which is exactly
    // what `addBlock` and `addRow` were.
    expect(owners).toEqual(["src/utils/ordering.ts"]);
  });
});
