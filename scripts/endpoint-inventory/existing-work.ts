/**
 * What the suite already reaches, derived rather than asserted (2026-09-09).
 *
 * ## Why this file exists
 *
 * Every generated bundle section carried the sentence "N endpoints, none of
 * which has a scenario document or an endpoint test yet". It was written once,
 * for the state of the repo on the day the bundle map was cut, and it was still
 * being printed 124 times after nine milestones had shipped tests across the
 * same surface. It was wrong for most bundles, and wrong in the expensive
 * direction: a session that believes nothing is tested writes a second test for
 * something that already has one. T30.8 hit exactly that — #577 claimed no
 * coverage while `auth-config`, `provinces-shape` and `health-ready` all had
 * tests.
 *
 * So the claim is now measured. The measurement is a heuristic and says so.
 *
 * ## What "reaches" means, precisely
 *
 * A test file reaches a **path** when it contains a string or template literal
 * that could be that path. It is deliberately path-level, not method-level: the
 * method is rarely adjacent to the literal, and the useful question is not "is
 * this exact verb exercised" but "where does the test for this surface live".
 * A file that already `GET`s `/admin/labels` is where the `DELETE` test belongs.
 *
 * Three rules keep it from flattering itself:
 *
 * 1. **Comments are stripped first.** A path named in a JSDoc block is prose.
 *    (A guard in this repo has twice matched its own documentation.)
 * 2. **An interpolation only fills a parameter.** `` `/${a}/${b}` `` normalises to
 *    `/{}/{}`, and a naive matcher lets that stand for every two-segment
 *    endpoint in the system — which is how a first draft of this reported the
 *    member inbox as covered by a divisions test. A `{}` on the *literal* side
 *    matches only a `{param}` on the *template* side; a static segment must be
 *    matched literally.
 * 3. **Only tests that drive the app count.** A unit test naming a path is
 *    describing it, not exercising it — and this module's own unit test made
 *    that concrete the hour it was written: its example strings put `/me/inbox`
 *    and `/cart/lines/{productId}` into the coverage map, and the gate caught a
 *    measurement that had begun counting its own instrument. Restricting the
 *    scan to the three directories that inject into a running app costs exactly
 *    those two paths and nothing else, measured across all 570.
 * 4. **Spec-walkers are excluded.** A test that iterates the OpenAPI document
 *    mentions every path in the system. `docs.test.ts` reaches 207 endpoints;
 *    the next-widest genuine test reaches 58. Anything above
 *    `SPEC_WALKER_FLOOR` is walking the spec, not exercising it.
 *
 * Kept pure — the caller reads the files — so every rule above is unit-testable
 * against strings.
 */

/**
 * A file reaching more endpoints than this is enumerating the OpenAPI document.
 * Set well clear of the widest real end-to-end test (58) so a genuinely broad
 * test is never discarded; the only file above it today is `docs.test.ts`.
 */
export const SPEC_WALKER_FLOOR = 100;

/**
 * Files that DRIVE the app across many routes to assert one cross-cutting fact
 * about all of them, and exercise none of their behaviour.
 *
 * 🔴 The floor above cannot catch these: they sit far below it.
 * `impersonation-denylist.test.ts` names seventeen routes to prove a support
 * session is refused on them — real requests, so the measurement is correct, and
 * no coverage of what any of those routes does. Two separate bundles were told
 * their endpoints were "already reached by a test under `test/endpoint/`" on the
 * strength of that one file, and both had to go and disprove it.
 *
 * Named rather than inferred, because "asserts one thing about many routes" is
 * not a property a literal scan can see. Add a file here only with the reason.
 */
export const CROSS_CUTTING_SWEEPS: readonly string[] = [
  // Proves an impersonated session is refused; says nothing about the routes.
  "test/endpoint/auth/impersonation-denylist.test.ts",
  // Counts what building the app costs (#1148) and sends no request at all.
  // Its per-prefix pin still matches 71 list paths (`"/admin/entries"` reads as
  // `/admin/entries/`), under the walker floor, and one of them turned a
  // content endpoint from "reached by nothing" into "reached".
  "test/contract/boot-cost.test.ts",
];

/**
 * The directories whose tests make requests against a running app.
 *
 * Everything else in `test/` — unit tests, the `_meta` registries that read
 * source, harness and performance tests — may legitimately name a path without
 * exercising it. Dropping them costs two paths across the whole surface, both
 * of which were this module's own examples.
 */
export const ROUTE_TEST_DIRS = ["test/endpoint/", "test/integration/", "test/contract/"] as const;

/** Can this file's mention of a path be evidence that the path is exercised? */
export function isRouteTest(file: string): boolean {
  return ROUTE_TEST_DIRS.some((dir) => file.startsWith(dir));
}

/** One file, and every request path it could be talking to. */
export interface ScannedFile {
  /** Repo-relative path, e.g. `test/endpoint/admin/labels.test.ts`. */
  file: string;
  /** The file's whole source. */
  source: string;
}

/** What already exists for one endpoint **path**. */
export interface ExistingWork {
  /** Files under `test/endpoint/` that reach it — the M30 tree. */
  endpointTests: string[];
  /** Files elsewhere in the suite that reach it. */
  otherTests: string[];
}

export interface ExistingWorkResult {
  /** Endpoint path → what reaches it. A path absent from the map is untouched. */
  byPath: Map<string, ExistingWork>;
  /** Files discarded by `SPEC_WALKER_FLOOR`, so the exclusion is never silent. */
  specWalkers: string[];
}

const LINE_COMMENT = /\/\/[^\n]*/g;
const BLOCK_COMMENT = /\/\*[\s\S]*?\*\//g;
const URL_LITERAL = /(["'`])(\/[^"'`\s]{0,200}?)\1/g;

/**
 * Every request path a source file could be talking to, normalised.
 *
 * Normalisation drops the query string (a filter is not a different endpoint),
 * drops a trailing slash, and rewrites `${…}` to `{}` so an interpolated
 * segment is distinguishable from a static one — rule 2 above depends on that
 * distinction surviving.
 */
export function urlLiteralsIn(source: string): string[] {
  const code = source.replace(BLOCK_COMMENT, " ").replace(LINE_COMMENT, " ");
  const found = new Set<string>();
  for (const match of code.matchAll(URL_LITERAL)) {
    const raw = match[2];
    if (raw === undefined) continue;
    const literal = normalisePath(raw.split("?")[0] ?? "");
    if (literal) found.add(literal);
  }
  return [...found].sort();
}

/** `/a/b/` → `/a/b`, `${x}` → `{}`; the root stays `/`. */
function normalisePath(path: string): string {
  const interpolated = path.replace(/\$\{[^}]*\}/g, "{}");
  const trimmed = interpolated.replace(/\/+$/, "");
  return trimmed === "" ? "/" : trimmed;
}

function isParam(segment: string): boolean {
  return segment.startsWith("{") && segment.endsWith("}");
}

/**
 * Could a test writing `literal` be calling `template`?
 *
 * Asymmetric on purpose (rule 2): a template's `{param}` accepts any concrete
 * value, but a literal's `{}` — an interpolated variable — can only be standing
 * in for a parameter. A static segment is never produced by interpolation.
 */
export function reaches(template: string, literal: string): boolean {
  const t = normalisePath(template).split("/");
  const l = normalisePath(literal).split("/");
  if (t.length !== l.length) return false;
  return t.every((segment, i) => {
    const other = l[i] ?? "";
    if (other === "{}") return isParam(segment);
    if (isParam(segment)) return true;
    return segment === other;
  });
}

/**
 * Fold the scanned files into "what already exists" per endpoint path.
 *
 * `paths` is every path in the surface — passing the whole surface rather than
 * one bundle's slice is what makes the spec-walker count meaningful.
 */
export function foldExistingWork(
  paths: readonly string[],
  files: readonly ScannedFile[],
): ExistingWorkResult {
  const unique = [...new Set(paths)];
  const literalsByFile = files
    .filter((f) => isRouteTest(f.file))
    .map((f) => ({ file: f.file, literals: urlLiteralsIn(f.source) }));

  const reachedBy = (file: { file: string; literals: string[] }, path: string): boolean =>
    file.literals.some((literal) => reaches(path, literal));

  const breadth = new Map<string, number>();
  for (const file of literalsByFile) {
    breadth.set(file.file, unique.filter((path) => reachedBy(file, path)).length);
  }
  const specWalkers = [...breadth]
    .filter(([, n]) => n > SPEC_WALKER_FLOOR)
    .map(([file]) => file)
    .sort();
  const walkers = new Set([...specWalkers, ...CROSS_CUTTING_SWEEPS]);

  const byPath = new Map<string, ExistingWork>();
  for (const path of unique) {
    const hits = literalsByFile
      .filter((file) => !walkers.has(file.file) && reachedBy(file, path))
      .map((file) => file.file)
      .sort();
    if (hits.length === 0) continue;
    byPath.set(path, {
      endpointTests: hits.filter((f) => f.startsWith("test/endpoint/")),
      otherTests: hits.filter((f) => !f.startsWith("test/endpoint/")),
    });
  }
  return { byPath, specWalkers };
}
