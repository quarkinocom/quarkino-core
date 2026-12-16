import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { CROSS_CUTTING, type Method } from "./cross-cutting.js";
import { POST_AS_QUERY } from "./post-as-query.js";
import { withoutComments } from "./org-scope-predicates.js";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import * as queues from "../../../src/lib/queue/queues.js";

/**
 * Conventions meta-test (M30 T30.6).
 *
 * The milestone's exit criteria say every write endpoint asserts its effect in
 * the database, and that no stale test file may outlive its endpoint. Both are
 * review rules, and review rules decay across fifty-seven bundles written by
 * parallel sessions. This file turns them into failures.
 *
 * Each rule is checked against `__fixtures__/`, files that deliberately break
 * it, so the meta-test itself cannot rot into a no-op that passes because it
 * checks nothing. The fixtures are excluded from the normal glob (they are
 * `.txt`, not `.test.ts`) and their verdict is asserted programmatically rather
 * than by letting them fail the suite.
 */

const ENDPOINT_ROOT = join(import.meta.dirname, "..");
const FIXTURES = join(import.meta.dirname, "__fixtures__");
const INVENTORY = join(import.meta.dirname, "../../../docs/endpoints/INVENTORY.md");

/** Directories whose contents are machinery, not endpoint tests. */
const NOT_ENDPOINT_TESTS = new Set(["_meta", "_conformance"]);

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (NOT_ENDPOINT_TESTS.has(entry) || entry === "__fixtures__") continue;
      walk(full, out);
    } else if (entry.endsWith(".test.ts")) {
      out.push(full);
    }
  }
  return out;
}

/** `GET /admin/users/{id}` → `get_admin_users_id`, the file-name form. */
function slugFor(id: string): string {
  return id
    .toLowerCase()
    .replace(/\{|\}/g, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

interface Endpoint {
  id: string;
  method: string;
  slug: string;
}

function readInventory(): Endpoint[] {
  const md = readFileSync(INVENTORY, "utf8");
  const out: Endpoint[] = [];
  for (const line of md.split("\n")) {
    if (!line.startsWith("| ") || line.startsWith("| ID") || line.startsWith("| ---")) continue;
    const cells = line.split("|").map((c) => c.trim());
    const id = cells[1];
    const method = cells[2];
    if (!id || !method) continue;
    out.push({ id, method, slug: slugFor(id) });
  }
  return out;
}

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
/**
 * What counts as a file asserting the effect of a write — as CALLS, in code.
 *
 * 🔴 This was five substrings — `"prisma"` and four kit helpers — tested with
 * `source.includes` (#1037). Two weaknesses, found together:
 *
 * - **A mention satisfied it.** `"prisma"` appears on the import line of every
 *   file that builds a fixture, so the rule checked that a file used the
 *   client, not that it read anything back. !251 pulled twenty renamed files
 *   under the rule at once and none went red — every one imported the client.
 *   A comment explaining why a file does NOT read a row back also passed.
 * - **It could not express an effect that is not a row.** `POST
 *   /media/uploads/local` stores bytes on disk and writes no row; its test
 *   asserts the bytes, and no marker could see that.
 *
 * So each entry is a call shape, matched on the source with its comments
 * removed by the scanner the scope rules share: a kit helper called, a
 * whole-database snapshot taken, or the client asked to READ — a
 * `prisma.<model>.findFirst(` or its siblings, or a raw query. A file whose
 * only `prisma` is an import or a fixture `create` now fails, and says so.
 */
const ROUND_TRIP_ASSERTIONS: readonly RegExp[] = [
  /\bexpect(?:Persisted|Gone|SoftDeleted|RowCount|ObjectStored)\s*\(/,
  /\bsnapshotDatabase\s*\(/,
  /\bprisma\s*\.\s*\w+\s*\.\s*(?:findFirst|findFirstOrThrow|findUnique|findUniqueOrThrow|findMany|count|aggregate|groupBy)\s*\(/,
  /\bprisma\s*\.\s*\$queryRaw/,
];

/** Does this file read an effect back, in code rather than in prose (#1037)? */
export function assertsAnEffect(source: string): boolean {
  const code = withoutComments(source);
  return ROUND_TRIP_ASSERTIONS.some((shape) => shape.test(code));
}

export interface ClaimedEndpoint {
  method: string;
  id: string;
}

/**
 * The endpoints a file claims, read from its `describe` titles.
 *
 * Exported so every rule below and the fixtures all ask ONE implementation.
 * A file that returns `[]` here is invisible to everything this meta-test does,
 * which is why `namesNoEndpoint` is a failure rather than a `continue` (#1027).
 */
export function claimedEndpoints(source: string): ClaimedEndpoint[] {
  return [...source.matchAll(/describe\(\s*[`"']([A-Z]+)(\s+\/[^`"']*)[`"']/g)].map((m) => ({
    method: m[1]!,
    id: `${m[1]!} ${m[2]!.split(" —")[0]!.trim()}`,
  }));
}

const ALL_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);

/**
 * The methods a file is SEEN to drive, read from its `app.inject` literals.
 *
 * 🔴 This UNDER-observes, by design and unavoidably: a test that calls through a
 * per-file helper leaves the literal in the helper, and the same scan was
 * measured as a coverage proxy earlier in this milestone at 142 against a real
 * 153. It may therefore only ever be used to say "you drive this and did not
 * declare it" — never "you declared this and do not drive it". Its error
 * direction is silence, so it nags and never lies (#1055).
 */
export function methodsDriven(source: string): string[] {
  const out = new Set<string>();
  for (const match of source.matchAll(/method:\s*[`"']([A-Za-z]+)[`"']/g)) {
    const verb = match[1]!.toUpperCase();
    if (ALL_METHODS.has(verb)) out.add(verb);
  }
  // `for (const method of ["POST", "PATCH", "PUT", "DELETE"] as const)` — the
  // loop a file writes when its claim is about every mutating method at once.
  for (const tuple of source.matchAll(/\[\s*((?:"(?:GET|POST|PUT|PATCH|DELETE)"\s*,?\s*)+)\]/g)) {
    for (const verb of tuple[1]!.matchAll(/"([A-Z]+)"/g)) out.add(verb[1]!);
  }
  return [...out];
}

/** The methods a test file exercises. */
export function methodsIn(source: string): string[] {
  return claimedEndpoints(source).map((endpoint) => endpoint.method);
}

/** The same claims, as inventory slugs. */
export function claimedSlugs(source: string): string[] {
  return claimedEndpoints(source).map((endpoint) => slugFor(endpoint.id));
}

/**
 * The verdict, so both the real files and the fixtures run through one
 * implementation.
 *
 * 🔴 Keyed on the ENDPOINTS a file claims rather than merely on their methods.
 * A write whose semantics are a query has no row to read back, and is excused
 * because `post-as-query.ts` declares it with a reason — never because the file
 * happens to contain one of the markers, which today is why every one of them
 * passes (#1037, #1055, #1066).
 */
export function violatesRoundTrip(source: string, endpoints: readonly ClaimedEndpoint[]): boolean {
  const rows = endpoints.filter(
    (endpoint) => WRITE_METHODS.has(endpoint.method) && !POST_AS_QUERY[endpoint.id],
  );
  if (rows.length === 0) return false;
  return !assertsAnEffect(source);
}

/** Does this file name no endpoint at all? Then both rules below are blind to it. */
export function namesNoEndpoint(source: string): boolean {
  return claimedSlugs(source).length === 0;
}

describe("endpoint test conventions", () => {
  const inventory = readInventory();
  const files = walk(ENDPOINT_ROOT);

  it("reads a non-empty inventory and a non-empty test tree", () => {
    // Guards every rule below: if either list were empty they would all pass vacuously.
    expect(inventory.length, "INVENTORY.md yielded no endpoints").toBeGreaterThan(300);
    expect(files.length, "no endpoint test files were found").toBeGreaterThan(0);
  });

  it("every endpoint test file maps to a real endpoint in the inventory", () => {
    const slugs = new Set(inventory.map((e) => e.slug));
    const orphans: string[] = [];
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      // The file claims its endpoints in its describe titles; at least one must exist.
      const claimed = claimedSlugs(source);
      // 🔴 Not a `continue` any more (#1027, #1036). This used to skip such a
      // file on the stated grounds that "the rule below covers writes" — and
      // the rule below reads the method out of the SAME titles, so it returned
      // early too. The fallback was the source of truth that had already
      // failed, and 39 of 228 files were invisible to both rules because of it.
      if (claimed.length === 0) continue;
      if (!claimed.some((slug) => slugs.has(slug))) {
        orphans.push(`${relative(ENDPOINT_ROOT, file)} → ${claimed.join(", ")}`);
      }
    }
    expect(
      orphans,
      `these test files name endpoints that are not in the inventory — a renamed or ` +
        `removed endpoint must not leave a stale test behind:\n  ${orphans.join("\n  ")}`,
    ).toEqual([]);
  });

  it("every write-endpoint test asserts its effect in the database", () => {
    const offenders: string[] = [];
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      if (violatesRoundTrip(source, claimedEndpoints(source))) {
        offenders.push(relative(ENDPOINT_ROOT, file));
      }
    }
    expect(
      offenders,
      `these files test a write endpoint without reading the row back — a 2xx is not ` +
        `proof (M30 exit criterion 3):\n  ${offenders.join("\n  ")}`,
    ).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // The rules above are only worth having if they can fail. These prove they do.
  // -------------------------------------------------------------------------

  it("the round-trip rule fails a file that writes without asserting persistence", () => {
    const bad = readFileSync(join(FIXTURES, "write-without-round-trip.txt"), "utf8");
    expect(
      violatesRoundTrip(bad, claimedEndpoints(bad)),
      "the fixture violates the rule, so the checker must flag it",
    ).toBe(true);
  });

  it("the round-trip rule passes the same file once it reads the row back", () => {
    const good = readFileSync(join(FIXTURES, "write-with-round-trip.txt"), "utf8");
    expect(violatesRoundTrip(good, claimedEndpoints(good))).toBe(false);
  });

  it("🔴 the round-trip rule is not satisfied by the client's NAME — an import or a comment (#1037)", () => {
    const mentions = readFileSync(join(FIXTURES, "write-mentions-the-client.txt"), "utf8");
    // The fixture imports the client, builds a fixture with it and explains in
    // a comment that nothing is read back. The old substring rule passed it.
    expect(mentions).toContain("prisma");
    expect(mentions).toContain("expectPersisted");
    expect(violatesRoundTrip(mentions, claimedEndpoints(mentions))).toBe(true);
  });

  it("the round-trip rule accepts an effect that is an OBJECT, not a row (#1037)", () => {
    const stored = readFileSync(join(FIXTURES, "write-with-object-round-trip.txt"), "utf8");
    expect(violatesRoundTrip(stored, claimedEndpoints(stored))).toBe(false);
  });

  it("the round-trip rule does not fire on a read-only endpoint test", () => {
    const readOnly = readFileSync(join(FIXTURES, "read-only.txt"), "utf8");
    expect(methodsIn(readOnly)).toEqual(["GET"]);
    expect(violatesRoundTrip(readOnly, claimedEndpoints(readOnly))).toBe(false);
  });

  // -------------------------------------------------------------------------
  // The shared queue double must stay in step with the real module.
  // -------------------------------------------------------------------------

  // -------------------------------------------------------------------------
  // A file that names no endpoint is either rule-shaped and declared, or a
  // mistake. It may no longer be neither (#1027, #1036).
  // -------------------------------------------------------------------------

  it("every file that names no endpoint is declared cross-cutting, with a reason", () => {
    const undeclared: string[] = [];
    for (const file of files) {
      const key = relative(ENDPOINT_ROOT, file);
      if (!namesNoEndpoint(readFileSync(file, "utf8"))) continue;
      if (!CROSS_CUTTING[key]) undeclared.push(key);
    }
    expect(
      undeclared,
      `these files name no endpoint in any describe title, so BOTH rules above are blind to ` +
        `them. Give each one a \`describe("METHOD /path — …")\` naming what it is a test OF, or ` +
        `— if it really asserts one rule ACROSS many endpoints — declare it in ` +
        `test/endpoint/_meta/cross-cutting.ts with a reason saying what it tests instead:\n  ` +
        `${undeclared.join("\n  ")}`,
    ).toEqual([]);
  });

  it("no declaration outlives the file it excuses", () => {
    const missing = Object.keys(CROSS_CUTTING).filter(
      (key) => !files.some((file) => relative(ENDPOINT_ROOT, file) === key),
    );
    expect(
      missing,
      `cross-cutting.ts names files that do not exist — a deleted or renamed test leaves an ` +
        `excuse behind, and the next file at that path inherits it:\n  ${missing.join("\n  ")}`,
    ).toEqual([]);
  });

  it("no declaration outlives the reason for it", () => {
    const grown = Object.keys(CROSS_CUTTING).filter((key) => {
      const file = files.find((f) => relative(ENDPOINT_ROOT, f) === key);
      return file !== undefined && !namesNoEndpoint(readFileSync(file, "utf8"));
    });
    expect(
      grown,
      `these files are declared cross-cutting but DO name an endpoint now, so they are checked ` +
        `by the rules above and the declaration is a stale exemption. Remove them from ` +
        `cross-cutting.ts:\n  ${grown.join("\n  ")}`,
    ).toEqual([]);
  });

  it("every declaration carries a reason that says what the file tests instead", () => {
    // Not "this is cross-cutting" — the path already says that much. An entry
    // whose reason could be "it tests several endpoints" is one that should
    // have been a rename, and a one-word reason is how this list would decay
    // into an exemption file.
    const thin = Object.entries(CROSS_CUTTING)
      .filter(([, entry]) => entry.reason.trim().length < 60)
      .map(([key]) => key);
    expect(
      thin,
      `these declarations do not say what the file is a test OF:\n  ${thin.join("\n  ")}`,
    ).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // A declared file names no endpoint, so `methodsIn` returns [] and the
  // round-trip rule used to return before it looked at anything. `methods` is
  // what puts these files back under it (#1055).
  // -------------------------------------------------------------------------

  it("every cross-cutting declaration states the methods it exercises", () => {
    const empty = Object.entries(CROSS_CUTTING)
      .filter(([, entry]) => entry.methods.length === 0)
      .map(([key]) => key);
    expect(
      empty,
      `a declaration with no methods excuses the file from the round-trip rule and says nothing ` +
        `in exchange, which is the exemption this registry exists not to be:\n  ${empty.join("\n  ")}`,
    ).toEqual([]);
  });

  it("declares every method the file is SEEN to drive", () => {
    // One direction only. The scan under-observes — a helper hides the literal —
    // so it may complain about a verb that is visibly driven and undeclared, and
    // may never complain that a declared verb is unused.
    const understated: string[] = [];
    for (const [key, entry] of Object.entries(CROSS_CUTTING)) {
      const file = files.find((candidate) => relative(ENDPOINT_ROOT, candidate) === key);
      if (!file) continue; // the rule above owns a declaration with no file
      const missing = methodsDriven(readFileSync(file, "utf8")).filter(
        (method) => !entry.methods.includes(method as Method),
      );
      if (missing.length > 0) understated.push(`${key} → ${missing.sort().join(", ")}`);
    }
    expect(
      understated,
      `these files drive a method their declaration does not list, so the round-trip rule is ` +
        `applied to less than the file does:\n  ${understated.join("\n  ")}`,
    ).toEqual([]);
  });

  it("every declared file that drives a write asserts its effect", () => {
    const offenders: string[] = [];
    for (const [key, entry] of Object.entries(CROSS_CUTTING)) {
      if (entry.noEffect) continue;
      if (!entry.methods.some((method) => WRITE_METHODS.has(method))) continue;
      const file = files.find((candidate) => relative(ENDPOINT_ROOT, candidate) === key);
      if (!file) continue;
      const source = readFileSync(file, "utf8");
      if (!assertsAnEffect(source)) offenders.push(key);
    }
    expect(
      offenders,
      `these files declare a write and read nothing back. A file that names no endpoint is not ` +
        `thereby excused from M30 exit criterion 3 — a 2xx is not proof:\n  ${offenders.join("\n  ")}`,
    ).toEqual([]);
  });

  it("no `noEffect` sits on a declaration that drives no write", () => {
    // Nothing to excuse, so the excuse is either a leftover or a misunderstanding.
    const pointless = Object.entries(CROSS_CUTTING)
      .filter(([, entry]) => entry.noEffect && !entry.methods.some((m) => WRITE_METHODS.has(m)))
      .map(([key]) => key);
    expect(
      pointless,
      `these carry a noEffect reason and drive no write:\n  ${pointless.join("\n  ")}`,
    ).toEqual([]);
  });

  it("every `noEffect` says why there is nothing to read back", () => {
    const thin = Object.entries(CROSS_CUTTING)
      .filter(([, entry]) => entry.noEffect !== undefined && entry.noEffect.trim().length < 60)
      .map(([key]) => key);
    expect(
      thin,
      `"it writes nothing" is a claim, not a reason — say what the write DOES:\n  ${thin.join("\n  ")}`,
    ).toEqual([]);
  });

  it("the cross-cutting rule fires on a file that names no endpoint", () => {
    const bad = readFileSync(join(FIXTURES, "names-no-endpoint.txt"), "utf8");
    expect(namesNoEndpoint(bad), "the fixture names no endpoint, so the checker must say so").toBe(
      true,
    );
    // …and the round-trip rule is blind to the very same file, which is the
    // reason the rule above cannot delegate to it.
    expect(methodsIn(bad)).toEqual([]);
    expect(violatesRoundTrip(bad, claimedEndpoints(bad))).toBe(false);
  });

  it("the cross-cutting rule does NOT fire on a file that names one", () => {
    const good = readFileSync(join(FIXTURES, "write-with-round-trip.txt"), "utf8");
    expect(namesNoEndpoint(good)).toBe(false);
  });

  // -------------------------------------------------------------------------
  // A write endpoint whose semantics are a QUERY. The round-trip rule excuses
  // it; these four keep the excuse from rotting into a list (#1055, #1066).
  // -------------------------------------------------------------------------

  it("no POST-as-query declaration outlives the endpoint it excuses", () => {
    const ids = new Set(inventory.map((endpoint) => endpoint.id));
    const missing = Object.keys(POST_AS_QUERY).filter((id) => !ids.has(id));
    expect(
      missing,
      `post-as-query.ts names endpoints the inventory no longer has — a renamed or removed route ` +
        `leaves an excuse behind, and the next endpoint at that id inherits it:\n  ` +
        `${missing.join("\n  ")}`,
    ).toEqual([]);
  });

  it("every POST-as-query declaration is still a write", () => {
    const methodOf = new Map(inventory.map((endpoint) => [endpoint.id, endpoint.method]));
    // A read needs no declaration: the inventory already renders `— rt` for it,
    // and an entry sitting on one is an exemption nobody can see the point of.
    const reads = Object.keys(POST_AS_QUERY).filter((id) => {
      const method = methodOf.get(id);
      return method !== undefined && !WRITE_METHODS.has(method);
    });
    expect(
      reads,
      `these are declared POST-as-query but are no longer write endpoints, so the declaration ` +
        `excuses nothing and should be removed:\n  ${reads.join("\n  ")}`,
    ).toEqual([]);
  });

  it("every POST-as-query declaration is claimed by a test file", () => {
    const claimed = new Set(
      files.flatMap((file) =>
        claimedEndpoints(readFileSync(file, "utf8")).map((endpoint) => endpoint.id),
      ),
    );
    const untested = Object.keys(POST_AS_QUERY).filter((id) => !claimed.has(id));
    expect(
      untested,
      `these endpoints are excused from the round-trip rule by a declaration and then tested by ` +
        `nobody — an exemption for a test that does not exist:\n  ${untested.join("\n  ")}`,
    ).toEqual([]);
  });

  it("every POST-as-query reason says what the endpoint returns instead of writing", () => {
    // Not "it is read-only" — the declaration already says that much. The reason
    // has to name the answer and where the no-row claim is proved, or name the
    // issue tracking the fact that it is not.
    const thin = Object.entries(POST_AS_QUERY)
      .filter(([, reason]) => reason.trim().length < 60)
      .map(([id]) => id);
    expect(
      thin,
      `these declarations do not say what the endpoint answers with:\n  ${thin.join("\n  ")}`,
    ).toEqual([]);
  });

  it("the round-trip rule excuses a declared POST-as-query endpoint — and ONLY because it is declared", () => {
    const exempt = readFileSync(join(FIXTURES, "post-as-query.txt"), "utf8");
    expect(claimedEndpoints(exempt).map((endpoint) => endpoint.id)).toEqual([
      "POST /orders/lookup",
    ]);
    expect(violatesRoundTrip(exempt, claimedEndpoints(exempt))).toBe(false);

    // The same file, one id swapped for a write nobody has declared, must fail.
    // Without this the pass above would prove only that the fixture is toothless
    // — which is the shape this whole registry exists to record.
    const undeclared = exempt.replace("POST /orders/lookup", "POST /orders/{id}/cancel");
    expect(claimedEndpoints(undeclared).map((endpoint) => endpoint.id)).toEqual([
      "POST /orders/{id}/cancel",
    ]);
    expect(
      violatesRoundTrip(undeclared, claimedEndpoints(undeclared)),
      "the fixture carries no round-trip marker, so an undeclared write in it must be flagged",
    ).toBe(true);
  });

  it("the shared queue mock covers every export of the real queue module", () => {
    const real = Object.keys(queues).sort();
    const mocked = Object.keys(makeQueueMocks()).sort();
    const missing = real.filter((name) => !mocked.includes(name));
    expect(
      missing,
      `test/helpers/queue-mocks.ts is missing ${missing.join(", ")} — a handler that ` +
        `enqueues onto one of these would hit undefined, not a double`,
    ).toEqual([]);
  });
});
