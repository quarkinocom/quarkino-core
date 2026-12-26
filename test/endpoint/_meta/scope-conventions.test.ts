import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { OWNABLE_MODELS } from "../../../src/services/authz/ownable.js";

/**
 * The scope and visibility rules, made mechanical (M33 T33.3c).
 *
 * `docs/authorization.md` says an ownable model's read paths narrow by the
 * caller. That is a review rule, and review rules decay — this one decayed
 * inside a single milestone. T33.3a wired `scopedWhere` into the admin entry
 * list, and the `?q=` branch of that very list took the fragment it was handed
 * and silently dropped it, because a raw-SQL query cannot apply a Prisma
 * fragment and nothing said so. Its tests passed: they asserted against Prisma
 * directly rather than through the route.
 *
 * So there are two rules here, not one, and the second is the one that matters.
 *
 *   1. A read path over an ownable model must ACCEPT the access rules, or be
 *      listed as deliberately unscoped with a reason.
 *   2. A read path that accepts them must APPLY them.
 *
 * Which rule catches which depends on how the parameters are declared, and both
 * pull their weight. The real `searchEntries` takes a named `ListEntriesParams`
 * interface, so its signature never says "scope" and rule 1 is what fires —
 * verified by removing the fix and watching it name the function. A function
 * that declares the parameter inline, as `accepts-but-drops-scope.txt` does,
 * satisfies rule 1 and is caught only by rule 2. So is the commonest shape of
 * all: a signature that names `viewer` and a body that never mentions it again.
 * A parameter is not a control.
 *
 * Like the conventions meta-test next door, each rule is checked against
 * `__fixtures__/` files that deliberately break it, so this file cannot rot
 * into a no-op that passes because it checks nothing.
 */

const REPO_ROOT = join(import.meta.dirname, "../../..");
const FIXTURES = join(import.meta.dirname, "__fixtures__");

/** How a read path names the access rules it was given. */
const ACCESS_PARAMS = ["viewer", "scope"] as const;

/**
 * Reads that are deliberately unscoped, each with the reason it is safe.
 *
 * This is the pressure valve, and it is deliberately noisy to use: adding a
 * line here is a decision somebody has to write down and a reviewer can see,
 * which is the opposite of an omission. Keyed by `function name` so a rename
 * re-opens the question.
 */
const DELIBERATELY_UNSCOPED: Record<string, string> = {
  countGroupsWithoutLocale:
    "D-012 D: the default language is the instance's, so it counts the translation groups of every " +
    "organisation with no record in a language; it returns two counts, never a row, and only the " +
    "developer-tier language surface calls it",
  listUrlEncodesForType:
    "collision avoidance for url-key generation — returns keys, never rows, and must " +
    "see every key or it mints a duplicate",
  referenceExists:
    "a uniqueness pre-check for the product-code generator; must see codes it may not read",
  mirrorEntryAvailability:
    "the write-side half of `updateEntry` (M38 T38.1b), run as commerce's part of " +
    "`content.entry.afterSave`: it re-reads the row that call is " +
    "already updating, to copy an availability edit onto the product's stock. The caller " +
    "resolved and authorised that entry through its own scoped read before the update began, " +
    "and the value never leaves the function — it goes into `product_units` for that same " +
    "product and nowhere else.",
  findEntryTypeKeys: "write-time REFERENCE validation — maps id to type key, exposes no content",
  findEntryPageKeys: "cache-key busting; the caller already holds the ids",
  findReferencedTitles:
    "titles for a refused publish, of entries the published one already points at and of its own " +
    "organisation: the editor who placed the reference chose them by title",
  findPublishedEntryIds:
    "a publish-time guard over ids the caller supplied; narrowing it would let a " +
    "restricted target silently fail validation instead of being refused",
  findSisters:
    "the languages of one group, for the back office: each caller resolved an entry of it through " +
    "its own scoped read first, and what it shows of a sister passes `maySeeSister`",
  earlyAccessOpenedBetween:
    "the content sweep, which acts as the system: it answers whether the sitemap is out of date, " +
    "a yes or a no, and never a row",
  findDuePublish: "the scheduled-sweep worker, which acts as the system and has no viewer",
  findDueUnpublish: "the scheduled-sweep worker, which acts as the system and has no viewer",
  findEntriesByIds:
    "hydration for ids an already-narrowed query produced; re-narrowing would be a " +
    "second source of truth for the same decision",
  createEntry: "a write",
  updateEntry: "a write",
  softDeleteEntry: "a write",
  publishEntry: "a write",
  unpublishEntry: "a write",
  writeEntryTracked:
    "a write — the publish/unpublish path, which diffs the row it updates (M37 T37.1b)",
  setEntrySchedule: "a write",
};

/** A top-level function block: its name, signature and body, crudely but sufficiently. */
interface FunctionBlock {
  name: string;
  source: string;
}

/**
 * Split a module into its function blocks.
 *
 * Deliberately textual, like the round-trip rule next door. A real parser would
 * be more precise and would also be a second thing to maintain; the fixtures
 * below are what keep the crude version honest.
 */
export function functionBlocks(source: string): FunctionBlock[] {
  // Three shapes, because the read paths use all three: a plain declaration, a
  // `const x = (…) =>`, and a provider's `run: async (…) =>` property.
  const pattern =
    /^(?:export\s+)?(?:async\s+)?function\s+(\w+)|^(?:export\s+)?const\s+(\w+)\s*=\s*(?:async\s*)?\(|^\s{2}(\w+):\s*(?:async\s*)?\(/gm;
  const starts: { name: string; index: number }[] = [];
  for (const match of source.matchAll(pattern)) {
    const name = match[1] ?? match[2] ?? match[3];
    if (name) starts.push({ name, index: match.index });
  }
  return starts.map((start, i) => ({
    name: start.name,
    source: source.slice(start.index, starts[i + 1]?.index ?? source.length),
  }));
}

/**
 * The parameter list, matched by balancing parentheses rather than by slicing
 * at the first `{`. An inline object type in the signature — `params: { scope?:
 * … }`, which is exactly how the dropped scope was declared — puts a brace
 * before the body, so the naive slice reads none of the parameters.
 */
export function signatureOf(source: string): string {
  const open = source.indexOf("(");
  if (open === -1) return "";
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === "(") depth += 1;
    else if (source[i] === ")") {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  return source.slice(open);
}

/** Does this block read rows of the model, through Prisma or raw SQL? */
export function readsModel(
  block: FunctionBlock,
  model: { delegate: string; table: string },
): boolean {
  const prismaRead = new RegExp(
    `\\.${model.delegate}\\.(findMany|findFirst|findUnique|count|aggregate|groupBy)`,
  );
  const rawRead = new RegExp(`FROM\\s+${model.table}\\b`, "i");
  return prismaRead.test(block.source) || rawRead.test(block.source);
}

/** The access params this block's SIGNATURE takes (the part before the body). */
export function acceptsAccess(block: FunctionBlock): string[] {
  const signature = signatureOf(block.source);
  return ACCESS_PARAMS.filter((name) => new RegExp(`\\b${name}\\b`).test(signature));
}

/** Does this block itself put an access rule into its query? */
function appliesDirectly(source: string): boolean {
  return (
    /\bparams\.(viewer|scope)\b/.test(source) ||
    /\bopts\.viewer\b/.test(source) ||
    /\bwhereFor\(|\bsqlFor\(/.test(source) ||
    /PUBLIC_VISIBILITY/.test(source)
  );
}

/**
 * Does the block apply an access rule — itself, or through a where-builder it
 * calls in the same file?
 *
 * One level of indirection is allowed on purpose: `searchEntriesAndTerms`
 * assembles its predicate in `entryWhere()`, which is where the rule belongs
 * and where a reader looking for it would go. Allowing arbitrary depth would
 * let the rule be satisfied by a call three files away that a reviewer would
 * never follow, so it stops here.
 */
export function appliesAccess(block: FunctionBlock, siblings: FunctionBlock[] = []): boolean {
  if (appliesDirectly(block.source)) return true;
  return siblings.some(
    (helper) =>
      helper.name !== block.name &&
      new RegExp(`\\b${helper.name}\\s*\\(`).test(block.source) &&
      appliesDirectly(helper.source),
  );
}

function loadPaths(): { file: string; blocks: FunctionBlock[] }[] {
  return OWNABLE_MODELS.flatMap((model) =>
    model.readPaths.map((file) => ({
      file,
      blocks: functionBlocks(readFileSync(join(REPO_ROOT, file), "utf8")),
    })),
  );
}

describe("record-scope conventions (M33 T33.3c)", () => {
  const paths = loadPaths();

  it("reads a non-empty ownable list and non-empty read paths", () => {
    expect(OWNABLE_MODELS.length).toBeGreaterThan(0);
    expect(paths.length).toBeGreaterThan(0);
    expect(paths.every((p) => p.blocks.length > 0)).toBe(true);
  });

  it("every read over an ownable model takes the access rules, or says why not", () => {
    const offenders: string[] = [];
    for (const model of OWNABLE_MODELS) {
      for (const file of model.readPaths) {
        const blocks = functionBlocks(readFileSync(join(REPO_ROOT, file), "utf8"));
        for (const block of blocks) {
          if (!readsModel(block, model)) continue;
          if (block.name in DELIBERATELY_UNSCOPED) continue;
          if (acceptsAccess(block).length > 0 || appliesAccess(block, blocks)) continue;
          offenders.push(`${file} → ${block.name}()`);
        }
      }
    }
    expect(
      offenders,
      `these read an ownable model without taking the caller into account. Give the ` +
        `function a \`viewer\` (and a \`scope\` where one applies), or add it to ` +
        `DELIBERATELY_UNSCOPED in this file with the reason it is safe:\n  ` +
        offenders.join("\n  "),
    ).toEqual([]);
  });

  it("a read that ACCEPTS the access rules also applies them", () => {
    const offenders: string[] = [];
    for (const model of OWNABLE_MODELS) {
      for (const file of model.readPaths) {
        const blocks = functionBlocks(readFileSync(join(REPO_ROOT, file), "utf8"));
        for (const block of blocks) {
          if (!readsModel(block, model)) continue;
          if (acceptsAccess(block).length === 0) continue;
          if (appliesAccess(block, blocks)) continue;
          offenders.push(`${file} → ${block.name}()`);
        }
      }
    }
    expect(
      offenders,
      `these take an access rule and never use it — the exact shape of the \`?q=\` ` +
        `branch that dropped T33.3a's scope. A parameter is not a control:\n  ` +
        offenders.join("\n  "),
    ).toEqual([]);
  });

  it("every ownable model has at least one reader that applies its rules", () => {
    const barren: string[] = [];
    for (const model of OWNABLE_MODELS) {
      const applied = model.readPaths.some((file) => {
        const blocks = functionBlocks(readFileSync(join(REPO_ROOT, file), "utf8"));
        return blocks.some((block) => readsModel(block, model) && appliesAccess(block, blocks));
      });
      if (!applied) barren.push(model.delegate);
    }
    expect(
      barren,
      `these models are declared ownable and no read path narrows by the caller — ` +
        `declaring a model is what starts the obligation:\n  ${barren.join("\n  ")}`,
    ).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // The rules are only worth having if they can fail. These prove they do.
  // -------------------------------------------------------------------------

  const fixture = (name: string) => readFileSync(join(FIXTURES, name), "utf8");
  const entryModel = OWNABLE_MODELS[0]!;

  it("flags a reader that ignores the caller entirely", () => {
    const [block] = functionBlocks(fixture("unscoped-reader.txt"));
    expect(readsModel(block!, entryModel)).toBe(true);
    expect(acceptsAccess(block!)).toEqual([]);
    expect(appliesAccess(block!)).toBe(false);
  });

  it("passes the same reader once it takes and applies a viewer", () => {
    const [block] = functionBlocks(fixture("scoped-reader.txt"));
    expect(readsModel(block!, entryModel)).toBe(true);
    expect(acceptsAccess(block!)).toContain("viewer");
    expect(appliesAccess(block!)).toBe(true);
  });

  it("flags a reader that ACCEPTS a scope and drops it — the real defect", () => {
    const [block] = functionBlocks(fixture("accepts-but-drops-scope.txt"));
    expect(readsModel(block!, entryModel)).toBe(true);
    // It takes the rule, so rule 1 is satisfied and would have let this through.
    expect(acceptsAccess(block!)).toContain("scope");
    // Rule 2 is the one that catches it.
    expect(appliesAccess(block!)).toBe(false);
  });

  it("does not fire on a function that touches no ownable model", () => {
    const [block] = functionBlocks(fixture("not-a-model-read.txt"));
    expect(readsModel(block!, entryModel)).toBe(false);
  });
});
