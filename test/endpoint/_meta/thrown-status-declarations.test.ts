import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  indexSource,
  reachableErrors,
  readsMultipart,
  routeRegistrations,
  withoutTryBlocks,
  THROWN_STATUS,
} from "./error-reach.js";
import { MULTIPART_REFUSAL_STATUSES } from "../../../src/plugins/errorHandler.plugin.js";

/**
 * A route declares the statuses its handler chain can THROW (#914, #969, #973, #994).
 *
 * W7.5 (#876) closed the half a schema can see: a request the validator refuses
 * answers 400, and every operation that can be refused now says so. This is the
 * other half, and it is the one a route author has no way to notice. `422` comes
 * from the domain `ValidationError` and `409` from `ConflictError` — statuses
 * produced three or four files BELOW the route, by a service the route file does
 * not import and whose name does not appear in it.
 *
 * Four issues are the same omission found by hand on four surfaces: shipping
 * method writes (409 + 422), bulk translation (422), reports (400) and ten of
 * the order desk's twenty-one routes (400). Found by hand, four times, is the
 * definition of something that should be derived.
 *
 * 🔴 **The derivation over-approximates, on purpose, and its blind spots are in
 * `error-reach.ts`'s header rather than here.** The short version: it is
 * structural, so a branch this route will never take still counts; it drops
 * calls inside a `try`, because a swallowed throw cannot reach a client; and it
 * starts at a NAMED handler, so 68 inline arrows are invisible. The last is why
 * the blindness itself is ratcheted below — an approximation that can quietly
 * widen is not a guard.
 */
const REPO_ROOT = process.cwd();

/**
 * Routes whose reachable class genuinely cannot arrive, with the reason.
 *
 * Every one of the eighty the derivation found on its first run was real, so
 * nothing had to be excused then. One does now, and its shape is the one this
 * map was written for: the reach is STRUCTURAL, and a guard the schema makes
 * unreachable is still a `new ValidationError` in a body the walk can see.
 *
 * 🔴 The bar for a row here is not "I do not think it can happen". It is: name
 * the check that refuses first, and say why it cannot be bypassed. An exemption
 * that only asserts the absence is indistinguishable from the omission it
 * excuses — which is the same trap `list-pagination-contract.test.ts` records
 * under two maps rather than one.
 *
 * The inverse guard — a status a route DECLARES and cannot answer — is
 * `declared-status-reach.test.ts` (#1095), and it is NOT this derivation turned
 * round: inverting an over-approximation of what is thrown gives an
 * under-approximation of what is unanswerable, which is the shape that deletes
 * a correct declaration. It builds its own over-approximation of what a route
 * can answer instead, and it does not reason about request schemas — so a
 * producer AJV makes unreachable stays invisible to it, and stays a row here,
 * by hand, naming its blocker.
 */
const EXEMPT: Readonly<Record<string, string>> = {
  "POST /:id/duplicate 422":
    "The service's only `ValidationError` is the `count` bound " +
    "(`entry-duplicate.service.ts`), and `duplicateEntryBodySchema` declares the SAME bound — " +
    '`{ type: "integer", minimum: 1, maximum: MAX_COPY_COUNT }` — under ' +
    "`additionalProperties: false`. Every value that could reach the service guard is refused " +
    "by AJV first, with 400 `REQUEST_VALIDATION`. The guard is defence in depth for the two " +
    "in-process callers (`entries.bulk.ts`, `entry-translation.service.ts`), which do not pass " +
    "through the schema. #992, asserted behaviourally in `entry-derivation.test.ts`. The " +
    "inverse guard (#1095) does not reason about request schemas, which is why this stays a " +
    "row rather than a finding.",
  "GET /:id/documents/:docId/download 503":
    "`redeemDownloadToken` throws it for an operator alone (`actor.isCaseAdmin`), whose route " +
    "declares it; this is the applicant's route, and a person opening their own paper is served " +
    "when the audit row is lost.",
};

const key = (verb: string, url: string, code: string) => `${verb} ${url} ${code}`;

describe("a route declares the statuses its handler chain can throw", () => {
  const index = indexSource(REPO_ROOT);
  const routes = routeRegistrations(REPO_ROOT);

  const resolved = routes.filter((route) => {
    if (!route.handler) return false;
    return Boolean(index.imports.get(join(REPO_ROOT, route.file))?.get(route.handler));
  });

  const findings = resolved.flatMap((route) => {
    const target = index.imports.get(join(REPO_ROOT, route.file))!.get(route.handler!)!;
    return [...reachableErrors(index, target.file, target.name)]
      .map((error) => ({ route, error, code: THROWN_STATUS[error]! }))
      .filter(({ code }) => !route.declared.has(code))
      .filter(({ code }) => !(key(route.verb, route.url, code) in EXEMPT));
  });

  it("finds the routes at all — the derivation must not rot", () => {
    // Measured 2026-09-18: 756 registrations, 68 with an inline handler, 2 the
    // handler regex cannot resolve, and 258 whose chain reaches at least one of
    // the five classes. The floors sit under those.
    expect(routes.length, "the route scan has collapsed").toBeGreaterThan(700);
    expect(resolved.length, "handler resolution has collapsed").toBeGreaterThan(600);

    const reaching = resolved.filter((route) => {
      const target = index.imports.get(join(REPO_ROOT, route.file))!.get(route.handler!)!;
      return reachableErrors(index, target.file, target.name).size > 0;
    });
    expect(reaching.length, "the reach finds nothing — check `reachableErrors`").toBeGreaterThan(
      200,
    );
  });

  it("does not widen its own blind spot (ratchet)", () => {
    // 🔴 An approximation whose UNSEEN half can grow silently is not a guard.
    // A new route written with an inline arrow is invisible to the reach, and
    // nothing else in the repository would say so — this is what says so.
    const inline = routes.filter((route) => !route.handler).length;
    const unresolved = routes.length - resolved.length - inline;
    expect(inline, "a new inline handler is a route this rule cannot see").toBeLessThanOrEqual(69); // 69: F-299 — the member PATCH was always inline; its `getMember(id, userId);` had been read as a handler named `userId`
    expect(unresolved, "a handler the scan cannot resolve").toBeLessThanOrEqual(2);
  });

  it("reads a swallowed throw as swallowed, and a real one as real", () => {
    // Both directions on one pair, because the try-block rule is the only place
    // the reach deliberately UNDER-approximates. `hrefIsNavigable` catches the
    // validator it calls and returns false, so every read that renders a menu
    // looked like it could answer 422 until the `try` was dropped.
    expect(withoutTryBlocks("a(); try { b(); } catch { c(); } d();")).not.toContain("b()");
    expect(withoutTryBlocks("a(); try { b(); } catch { c(); } d();")).toContain("c()");
    expect(withoutTryBlocks("a(); try { b(); } catch { c(); } d();")).toContain("d()");

    const menu = join(REPO_ROOT, "src/services/menu/menu-item-validation.ts");
    expect(
      [...reachableErrors(index, menu, "hrefIsNavigable")],
      "a reader that catches its validator throws nothing",
    ).toEqual([]);
    expect(
      [...reachableErrors(index, menu, "resolveLinkHref")],
      "the validator it calls really does throw",
    ).toContain("ValidationError");
  });

  it("every status a handler chain can throw is declared", () => {
    const report = findings
      .map((f) => `  ${f.route.verb} ${f.route.url} (${f.route.file}) — ${f.error} → ${f.code}`)
      .sort()
      .join("\n");
    expect(
      findings.map((f) => key(f.route.verb, f.route.url, f.code)),
      findings.length === 0
        ? ""
        : `${findings.length} route(s) can throw a status they do not declare. Add it to the ` +
            "route's `response` map, or name the route in EXEMPT here WITH the reason the class " +
            `cannot arrive.\n${report}`,
    ).toEqual([]);
  });

  it("every exemption still names a route that would otherwise offend", () => {
    // The same ratchet the conformance allowlist grew in W7.5: an exemption that
    // excuses nothing is a rule with a hole in the shape of its own history.
    const live = new Set<string>();
    for (const route of resolved) {
      const target = index.imports.get(join(REPO_ROOT, route.file))!.get(route.handler!)!;
      for (const error of reachableErrors(index, target.file, target.name)) {
        const code = THROWN_STATUS[error]!;
        if (!route.declared.has(code)) live.add(key(route.verb, route.url, code));
      }
    }
    const stale = Object.keys(EXEMPT).filter((entry) => !live.has(entry));
    expect(stale, `exemptions that excuse nothing:\n  ${stale.join("\n  ")}`).toEqual([]);
  });
});

/**
 * A route that reads a multipart body declares what the PARSER can refuse
 * (#924, #1038).
 *
 * The same shape one layer further out. `@fastify/multipart` aborts before any
 * handler runs, so the route file cannot see the statuses at all — 413 for a
 * file over the ceiling, 415 for a body that is not multipart, 400 for a stream
 * that closed early or a field name it will not accept. Every one of them used
 * to arrive as `BAD_REQUEST` carrying the plugin's literal English string.
 *
 * The statuses come from `MULTIPART_REFUSAL_STATUSES`, which the handler that
 * produces them exports. Retyping them here would let the two drift, and the
 * direction they would drift in is the silent one: a status dropped from the
 * handler leaves this guard demanding a declaration nothing can produce, and a
 * status ADDED leaves it green over a hole.
 *
 * Derived from the handler chain rather than from a list of "the upload
 * routes", because a list is the thing somebody forgets to add to.
 */
describe("a multipart route declares what the parser can refuse (#924, #1038)", () => {
  const index = indexSource(REPO_ROOT);
  const routes = routeRegistrations(REPO_ROOT);

  const multipart = routes.filter((route) => {
    if (!route.handler) return false;
    const target = index.imports.get(join(REPO_ROOT, route.file))?.get(route.handler);
    return Boolean(target && readsMultipart(index, target.file, target.name));
  });

  it("finds the multipart routes — nine of them, measured 2026-09-18", () => {
    // A floor, because a derivation that stops matching leaves the assertion
    // below green over an empty set. Nine today: admin media (×2 + uploads),
    // imports, case documents, form file fields, the local upload, claim
    // evidence and the UGC attachment.
    expect(multipart.length, "the multipart derivation has collapsed").toBeGreaterThanOrEqual(7);
    expect(multipart.map((r) => r.file)).toContain("src/routes/media/uploads.routes.ts");
  });

  it("declares every status the parser can answer with on every one of them", () => {
    const short = multipart.flatMap((route) =>
      MULTIPART_REFUSAL_STATUSES.filter((code) => !route.declared.has(String(code))).map(
        (code) => `  ${route.verb} ${route.url} (${route.file}) — ${code}`,
      ),
    );
    expect(
      short,
      "These routes read a multipart body, so the parser can refuse them with a status they do " +
        "not declare. The refusals are mapped in `errorHandler.plugin.ts`; the declarations are " +
        `the route's half.\n${short.join("\n")}`,
    ).toEqual([]);
  });
});
