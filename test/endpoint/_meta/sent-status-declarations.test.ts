import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { indexSource, reachedFunctions, routeRegistrations } from "./error-reach.js";

/**
 * A route declares every status its handler SENDS by literal (#1143).
 *
 * The two guards beside this one judge the statuses a chain can THROW
 * (`thrown-status-declarations.test.ts`) and the declarations nothing on the
 * chain produces (`declared-status-reach.test.ts`). Neither judged the third
 * way a status reaches the wire: a handler writing it itself, with
 * `reply.code(202)`. `declared-status-reach` counts such a literal as a
 * PRODUCER, so it is read in one direction and never demanded in the other.
 *
 * 🔴 That is how `GET /admin/forms/:id/submissions/export` answered an
 * undeclared 202 for as long as it existed, and how #1134's benchmark counted
 * twenty of them as successes while every export behind them failed. A
 * generated client has no type for a status the document does not name, and
 * treats it as an unknown success.
 *
 * The first run found ten more of the same shape: two `DELETE`s answering 204
 * with no success status declared at all, and eight conditional reads
 * answering 304 without saying so, beside five that did.
 *
 * ## What counts as sending
 *
 * A literal inside `.code(…)` or `.status(…)`, anywhere on the chain the walk
 * reaches, from 200 to 499. Not a `statusCode:` property: that is also how a
 * stored redirect names its 301, and four admin writes that create redirects
 * would be demanded to declare a status they never answer with. Not 5xx: every
 * route can answer 500 and none declares it (`error-reach.ts`).
 *
 * The walk's blind spots are `error-reach.ts`'s: an inline handler is not
 * judged, and a status sent through a dynamic call is not seen. Both leave a
 * status unjudged; neither produces a false finding.
 */
const REPO_ROOT = process.cwd();

/** The statuses a body sends itself, by literal. */
export function sentStatuses(body: string): number[] {
  const out: number[] = [];
  for (const call of body.matchAll(/\.(?:code|status)\(\s*([2-4]\d\d)\s*\)/g)) {
    out.push(Number(call[1]));
  }
  return out;
}

/** The statuses sent on a chain that its route does not declare. */
export function undeclaredSent(bodies: readonly string[], declared: ReadonlySet<string>): number[] {
  const sent = new Set(bodies.flatMap(sentStatuses));
  return [...sent].filter((status) => !declared.has(String(status))).sort();
}

describe("a route declares every status its handler sends (#1143)", () => {
  const index = indexSource(REPO_ROOT);
  const judged = routeRegistrations(REPO_ROOT).flatMap((route) => {
    if (!route.handler) return [];
    const target = index.imports.get(join(REPO_ROOT, route.file))?.get(route.handler);
    if (!target) return [];
    const bodies = [...reachedFunctions(index, target.file, target.name)].map((key) => {
      const [owner, fn] = key.split("::") as [string, string];
      return index.blocks.get(owner)?.get(fn) ?? "";
    });
    return [{ route, bodies }];
  });

  it("judges a real population — a walk that stopped would pass everything", () => {
    // Measured 2026-09-22: 694 routes judged, 638 of them sending a literal.
    expect(judged.length).toBeGreaterThan(600);
    const sending = judged.filter(({ bodies }) => bodies.some((b) => sentStatuses(b).length > 0));
    expect(
      sending.length,
      "no route sends a literal status — check `sentStatuses`",
    ).toBeGreaterThan(500);
  });

  it("every status a handler sends is declared by its route", () => {
    const findings = judged.flatMap(({ route, bodies }) =>
      undeclaredSent(bodies, route.declared).map(
        (status) => `${route.file} ${route.verb.toUpperCase()} ${route.url} → ${status}`,
      ),
    );
    expect(findings).toEqual([]);
  });
});

describe("the rule can fail", () => {
  it("reads a sent literal, and not a stored redirect's status", () => {
    expect(sentStatuses("return reply.code(202).send({ job })")).toEqual([202]);
    expect(sentStatuses("reply.status(304).send()")).toEqual([304]);
    expect(sentStatuses("create({ data: { statusCode: 301 } })")).toEqual([]);
    expect(sentStatuses("reply.code(500).send(e); reply.code(status)")).toEqual([]);
  });

  it("reports what is sent and not declared, and only that", () => {
    const chain = ["reply.code(202).send(x)", "return reply.code(200).send(y)"];
    expect(undeclaredSent(chain, new Set(["200", "401"]))).toEqual([202]);
    expect(undeclaredSent(chain, new Set(["200", "202"]))).toEqual([]);
  });
});
