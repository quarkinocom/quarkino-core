import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  REPO_ROOT,
  isCatalogueFile,
  readSource,
  sourceFiles,
  withoutComments,
} from "./org-scope-predicates.js";

/**
 * A refusal the code wrote must be a refusal a request can reach (#968).
 *
 * ## The defect this file comes from
 *
 * `layout.version_invalid` — "“{value}” is not a version this page was ever read
 * at." — existed, was translated into both locales, carried the offending value,
 * and **no request could produce it**. `parseVersion` was evaluated inside
 * `runRearrangement`'s callback, whose `catch` replaced every non-conflict error
 * with the generic `layout.arrangement_mismatch`. An editor whose row list was
 * perfect was told to go and check their row ids.
 *
 * The same `catch` turned a constraint violation, a dropped connection and a
 * Prisma fault inside the transaction into `400 BAD_REQUEST`: a server fault
 * reported as the editor's mistake, invisible to anything alerting on 5xx.
 *
 * ## Two rules, because there are two ways a message becomes unreachable
 *
 * They are different failures and only one of them is cheap:
 *
 *  1. **Nothing names it.** The key is in the catalogue and no code, migration or
 *     seed mentions it. Cheap to derive, and worth having — but it is **NOT** the
 *     kind #968 was.
 *  2. **Something names it and something else rewrites it.** A `catch` that
 *     assigns an HTTP status to every error it sees swallows the specific
 *     refusal raised inside it. That is #968, and it is what rule 2 finds.
 *
 * 🔴 Stated before either number is read as a result: **rule 1 could not have
 * found #968.** `layout.version_invalid` was referenced, thrown, and shadowed one
 * frame out — reachable by every static measure and unreachable in fact.
 */

// ---------------------------------------------------------------------------
// Rule 1 — a key nothing names
// ---------------------------------------------------------------------------

/** Every `.ts`/`.sql` under a directory, skipping Prisma's generated client. */
function filesUnder(dir: string, extensions: string[]): string[] {
  const out: string[] = [];
  const walk = (at: string): void => {
    for (const name of readdirSync(at)) {
      const path = join(at, name);
      if (statSync(path).isDirectory()) {
        if (name !== "generated" && name !== "node_modules") walk(path);
      } else if (extensions.some((extension) => path.endsWith(extension))) {
        out.push(path);
      }
    }
  };
  walk(join(REPO_ROOT, dir));
  return out;
}

/** The English catalogue is the population: `fa` is asserted to match it elsewhere. */
function catalogueKeys(): string[] {
  const out: string[] = [];
  for (const file of sourceFiles().filter((f) => isCatalogueFile(f, "en"))) {
    for (const m of readSource(file).matchAll(/"([a-z0-9_]+\.[a-z0-9_.]+)":/g)) out.push(m[1]!);
  }
  return out;
}

/**
 * Everything a key could be named from: the code, the migrations and the seed.
 *
 * `prisma/` is in it because several vocabularies live in `name_key` columns —
 * an order state's label is seeded, not written in TypeScript, and a rule that
 * looked only at `src/` would report the whole workflow vocabulary as dead.
 *
 * 🔴 Comments are stripped, and that is #997. `transfer.saved_view_not_yours`
 * was thrown from nowhere: its only two occurrences outside the catalogues were
 * **doc comments, and both were wrong about it** — one justified keeping the key
 * by naming a path that throws a different one. Reading comments as producers
 * means a key survives on the strength of a sentence describing it, and the
 * sentence is exactly the artefact that rots when the throw is removed. A
 * mention is not a production. (lane contract, 2026-09-19.)
 */
function nameableText(): string {
  const code = sourceFiles().filter((f) => !isCatalogueFile(f));
  return [
    ...code.map((f) => withoutComments(readSource(f))),
    ...filesUnder("prisma", [".sql", ".ts"]).map((f) => readFileSync(f, "utf8")),
  ].join("\n");
}

/**
 * Prefixes the code builds with a template literal, DERIVED rather than listed.
 *
 * `authz.resource.${entry.resourceKey}` means every `authz.resource.*` key is
 * reachable without appearing anywhere as a literal. Deriving these is the
 * difference between a rule and a list: a new dynamic family stops being a
 * false finding the moment somebody writes it.
 *
 * 🔴 The separator is `[._]`, not `.`, and that is the whole finding of #1100.
 * A key is assembled two ways — `authz.resource.${key}` ends a SEGMENT, and
 * `collection.arrangement_${reason}` ends a WORD inside one. Reading only the
 * first shape reported nine live refusals as dead, and the triage this file
 * asks for is "delete by default": the narrow regex would have deleted three
 * `collection.arrangement_*`, four `tax.vat_id_*` and two `report.drill_*`
 * refusals that a request reaches today. A detector for a naming convention has
 * to cover every spelling the convention permits, because the cost of a miss is
 * paid by whoever trusts the list. (lane contract, 2026-09-19.)
 *
 * A prefix must contain a `.`: without one it is a partial namespace, not a
 * family — `order_` from some unrelated template would otherwise claim every
 * `order_desk.*` key in the catalogue.
 */
function dynamicPrefixes(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/`([a-z0-9_]+(?:\.[a-z0-9_]+)*[._])\$\{/g)) {
    if (m[1]!.includes(".")) out.add(m[1]!);
  }
  return [...out];
}

/**
 * Keys nothing names. **Meant to stay empty** (#1100, #997) but for a key that
 * stored rows still carry, which says so.
 *
 * It held 59 on 2026-09-19. Nine were never unreachable at all — the detector
 * above could not see a prefix built with `_${...}` — and the remaining fifty
 * were deleted from both catalogues, plus `transfer.saved_view_not_yours` that
 * only a comment kept alive. Every one was dead vocabulary; NONE was a refusal
 * waiting to be wired, which was the other hypothesis and the more interesting
 * one. The three shapes are written up in §12.6 of the wave-8 doc.
 *
 * So a row here is now a debt, not a record: a key that lands in this list is
 * one somebody must delete or raise. The rule fails in BOTH directions, so the
 * list cannot grow silently and cannot rot into a record of what used to be
 * true.
 *
 * 🔴 **The bound, stated because an empty list invites trust it has not earned.**
 * This sees a key named NOWHERE — in `src/` outside the catalogues (comments
 * stripped), in `prisma/`, or under a dynamically built prefix. It cannot see:
 * a key named only by a value in the DATABASE (checked once, by hand, against
 * every text column on 2026-09-19 — no hits across 70 columns), a key composed
 * from parts (`"a." + b`), or a key referenced and then SHADOWED at runtime,
 * which is #968 and needs rule 2 below.
 */
const UNREACHABLE: string[] = [
  // Written on orders' timelines by v1.0.0-rc.3 and by nothing since #337. The
  // rows keep the key and are read through the catalogue, so it stays.
  "order.event.added_piece_unavailable",
];

describe("a refusal the code wrote is a refusal a request can reach (#968)", () => {
  const text = nameableText();
  const prefixes = dynamicPrefixes(text);
  const keys = catalogueKeys();
  const reachable = (key: string): boolean =>
    text.includes(key) || prefixes.some((prefix) => key.startsWith(prefix));
  // A menu item's search words are read beside its label (`nav.service.ts`): named with it, dead with it.
  const labelOf = (key: string) => key.replace(/(\.item\.[a-z_]+)\.search_words$/, "$1");

  it("names no message key that nothing in the codebase can produce", () => {
    const found = keys.filter((key) => !reachable(labelOf(key)) && !UNREACHABLE.includes(key));
    expect(
      found,
      "a message key is in both locale catalogues and nothing names it — no code, no migration, " +
        "no seed, and no dynamic prefix the codebase builds. Either it is dead vocabulary left by " +
        "a rename (delete it from both locales) or a refusal that was written and never wired " +
        "(raise it). #1100 triaged 59 of these and every one was the first kind, so start there " +
        "— but read the surface before deleting, because the answer was different nine times.",
    ).toEqual([]);
    // 11.5 s of the 15 s default on the runner (pipeline 8101): it gets 60 s.
  }, 60_000);

  it("holds no row that has become reachable", () => {
    // The other direction. Without it the list rots into a record of what used
    // to be true, and the rule above keeps passing over keys that were repaired.
    const stale = UNREACHABLE.filter((key) => reachable(key));
    expect(stale, "this key is named by the codebase now — take it out of UNREACHABLE").toEqual([]);
  });

  it("holds no row that is not in the catalogue at all", () => {
    const gone = UNREACHABLE.filter((key) => !keys.includes(key));
    expect(gone, "this key was deleted from the catalogue — take it out of UNREACHABLE").toEqual(
      [],
    );
  });

  it("🔴 rule 1 would not have found #968, and here is the proof", () => {
    // `layout.version_invalid` is named by the code — it always was, from the
    // moment it was written. It was unreachable because something ELSE rewrote
    // it, one frame out, which no reference count can see. This assertion is
    // here so the file cannot be read as claiming more than it does.
    expect(reachable("layout.version_invalid")).toBe(true);
    expect(UNREACHABLE).not.toContain("layout.version_invalid");
  });

  it("is looking at a population that exists", () => {
    expect(keys.length).toBeGreaterThanOrEqual(1500);
    expect(prefixes.length).toBeGreaterThanOrEqual(5);
  });

  it("🔴 still tells a named key from an unnamed one — the positive control", () => {
    // UNREACHABLE is empty, so the rule above now asserts an EMPTY set, and an
    // empty expectation is the one that keeps passing after its matcher stops
    // matching. A `catalogueKeys()` that parsed nothing, or a `reachable()`
    // that returned true for everything, would both be green all the way.
    expect(reachable("order.not_found")).toBe(true);
    expect(reachable("zzz_nothing.names_this_key")).toBe(false);
    expect(reachable(labelOf("nav.item.people_users.search_words"))).toBe(true);
    expect(reachable(labelOf("nav.item.people_nobody.search_words"))).toBe(false);
    // And both halves of `reachable` work: the literal and the dynamic prefix.
    expect(text.includes("order.not_found")).toBe(true);
    expect(prefixes.some((prefix) => "collection.arrangement_missing".startsWith(prefix))).toBe(
      true,
    );
  });
});

// ---------------------------------------------------------------------------
// Rule 2 — a catch that assigns an HTTP status to everything
// ---------------------------------------------------------------------------

/** Blank out comments while keeping line numbers, so a finding can be located. */
const withoutCommentsKeepingLines = (source: string): string =>
  withoutComments(source, { blank: true });

/** The classes that fix an HTTP status, read from the module that defines them. */
function statusBearingClasses(): string[] {
  return [
    ...readSource("src/utils/app-error.ts").matchAll(
      /export class (\w+) extends (?:AppError|Error)\b/g,
    ),
  ].map((m) => m[1]!);
}

/**
 * Every `catch` that raises a status-bearing error and never re-throws what it
 * caught — the shape that turns a server fault into somebody's typo.
 *
 * A sentinel (`ZipReadError`, `ProviderError`, `TypstRenderError`) is not one of
 * these: those name what happened and leave the status to a caller, which is the
 * pattern this rule exists to protect rather than to forbid.
 */
function statusAssigningCatches(sources: { file: string; source: string }[]): string[] {
  const classes = statusBearingClasses();
  const raises = new RegExp(`throw new (${classes.join("|")})\\s*\\(`);
  const found: string[] = [];
  for (const { file, source } of sources) {
    for (const m of source.matchAll(/catch\s*\(\s*(\w+)\s*\)\s*\{/g)) {
      let i = m.index! + m[0].length;
      let depth = 1;
      while (i < source.length && depth > 0) {
        if (source[i] === "{") depth++;
        else if (source[i] === "}") depth--;
        i++;
      }
      const body = source.slice(m.index! + m[0].length, i - 1);
      if (new RegExp(`throw\\s+${m[1]!}\\b`).test(body)) continue;
      if (!raises.test(body)) continue;
      found.push(`${file}:${source.slice(0, m.index!).split("\n").length}`);
    }
  }
  return found;
}

describe("no catch assigns an HTTP status to every error it sees (#968)", () => {
  const sources = sourceFiles().map((file) => ({
    file,
    source: withoutCommentsKeepingLines(readSource(file)),
  }));

  it("finds the shape when it is there — the positive control", () => {
    // 🔴 The set this rule guards is EMPTY, and an empty expectation is the one
    // that passes when the matcher stops matching. So the matcher is run
    // against `runRearrangement` as it was before this repair, and must find it.
    const before = `
      async function runRearrangement(entryId, run) {
        try {
          await run();
        } catch (error) {
          if (error instanceof LayoutVersionConflict) {
            throw new ConflictError({ messageKey: "layout.rearrangement_conflict" });
          }
          throw new BadRequestError({ messageKey: "layout.arrangement_mismatch" });
        }
      }
    `;
    expect(statusAssigningCatches([{ file: "fixture.ts", source: before }])).toHaveLength(1);

    // And the repaired shape is clean, so the rule is discriminating rather
    // than merely loud: the difference between them is the `throw error`.
    const after = before.replace(
      `throw new BadRequestError({ messageKey: "layout.arrangement_mismatch" });`,
      `if (error instanceof LayoutArrangementMismatch) {
         throw new BadRequestError({ messageKey: "layout.arrangement_mismatch" });
       }
       throw error;`,
    );
    expect(statusAssigningCatches([{ file: "fixture.ts", source: after }])).toEqual([]);
  });

  it("finds none in src/", () => {
    expect(
      statusAssigningCatches(sources),
      "this `catch` gives every error it sees an HTTP status, so a dropped connection, a " +
        "constraint violation and a specific refusal raised inside it all come back as the same " +
        "client error — and none of them as a 5xx anything can alert on. Translate what you " +
        "recognise by TYPE and re-throw the rest (#968).",
    ).toEqual([]);
  });

  it("is looking at a population that exists", () => {
    expect(sources.length).toBeGreaterThanOrEqual(400);
    expect(statusBearingClasses().length).toBeGreaterThanOrEqual(10);
    // And there really are catches to look at — a `catch` regex that stopped
    // matching would empty the rule above without emptying this one.
    expect(sources.filter((s) => /catch\s*\(/.test(s.source)).length).toBeGreaterThanOrEqual(50);
  });
});
